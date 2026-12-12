import { Component, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Canvas, useThree } from '@react-three/fiber'
import { NeutralToneMapping, Vector3 } from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { lightShowroom } from './lighting'
import { buildShowroom } from './architecture'
import { layout, viewpoints, type Viewpoint } from './layout'
import { loadSurfaceImages, type SurfaceImages } from './surfaceMaps'
import { productCatalogue } from '../../products/catalog'
import type { ProductDefinition } from '../../products/types'
import type { ProductSelection } from './productSelection'
import { ShowroomProducts } from './ShowroomProducts'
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

function OverviewCamera({ view, revision }: { view: Viewpoint; revision: number }) {
  const get = useThree(state => state.get)
  useLayoutEffect(() => {
    const { camera, gl, invalidate } = get()
    const pose = viewpoints[view]
    const radius = Math.min(layout.width, layout.depth) / 2 - 0.6
    const target = new Vector3(0, 1.45, 0)
    camera.position.setFromSphericalCoords(radius * pose.distance,
      Math.PI / 2 - pose.elevation, pose.azimuth).add(target)
    const controls = new OrbitControls(camera, gl.domElement)
    controls.target.copy(target)
    controls.enablePan = false
    controls.minDistance = radius * 0.55
    controls.maxDistance = radius
    controls.minPolarAngle = Math.acos((layout.height - 0.6 - target.y) / radius)
    controls.maxPolarAngle = Math.PI / 2 - 0.055
    controls.rotateSpeed = 0.5
    const requestFrame = () => invalidate()
    controls.addEventListener('change', requestFrame)
    controls.update()
    invalidate()
    return () => {
      controls.removeEventListener('change', requestFrame)
      controls.dispose()
    }
  }, [get, view, revision])
  return null
}

export default function NexTechShowroom({ products }: { products: readonly ProductDefinition[] }) {
  const [productStatus, setProductStatus] = useState('')
  const [available, setAvailable] = useState<ProductSelection[]>([])
  const [selected, setSelected] = useState<ProductSelection | null>(null)
  const [hovered, setHovered] = useState<ProductSelection | null>(null)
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
  useEffect(() => {
    if (!selected) return
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      if (document.activeElement === dismissButton.current) productMenu.current?.focus()
      setSelected(null)
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [selected])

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
              onAvailable={setAvailable} onHover={setHovered} onSelect={setSelected} />
            <OverviewCamera view={view} revision={revision} />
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
            <select value={view} onChange={event => {
              setHovered(null)
              setView(event.target.value as Viewpoint)
            }}>
              {(Object.keys(viewpoints) as Viewpoint[]).map(key =>
                <option key={key} value={key}>{viewpoints[key].label}</option>)}
            </select>
          </label>
          <button type="button" onClick={reset}>Reset view</button>
        </div>
        <div className="zone-controls zone-selection">
          {available.length > 0 && <details className="zone-product-menu">
            <summary ref={productMenu}>Choose a product</summary>
            <div>
              {available.map(item => (
                <button key={item.displayLocationId} type="button" aria-pressed={selected === item}
                  onClick={() => setSelected(item)}>
                  {productCatalogue.find(product => product.id === item.productId)?.name}
                </button>
              ))}
            </div>
          </details>}
          <div className="zone-selection-panel" hidden={!selectedName}>
            <span role="status">{selectedName}</span>
            <button ref={dismissButton} type="button" onClick={() => {
              productMenu.current?.focus()
              setSelected(null)
            }}>Dismiss</button>
          </div>
        </div>
      </ZoneBoundary>
    </section>
  )
}
