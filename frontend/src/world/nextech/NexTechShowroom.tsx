import { Component, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Canvas, useThree } from '@react-three/fiber'
import { NeutralToneMapping } from 'three'
import { lightShowroom } from './lighting'
import { buildShowroom } from './architecture'
import { viewpoints, type Viewpoint } from './layout'
import { loadSurfaceImages, type SurfaceImages } from './surfaceMaps'
import { productCatalogue } from '../../products/catalog'
import ProductViewer from '../../products/ProductViewer'
import type { ProductDefinition } from '../../products/types'
import type { ProductSelection } from './productSelection'
import { ShowroomProducts } from './ShowroomProducts'
import { ShowroomCamera, type ShowroomCameraMode, type ShowroomOverview } from './ShowroomCamera'
import { PlayerCharacter, type CharacterSpawn } from '../../player/PlayerCharacter'
import { nexTechCharacterUrl, useCharacterAsset } from '../../player/characterAsset'
import type { LocomotionState } from '../../player/characterAnimation'
import './showroom.css'

const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)')
function subscribeMotion(listener: () => void) {
  motionPreference.addEventListener('change', listener)
  return () => motionPreference.removeEventListener('change', listener)
}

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

type Inspection = {
  product: ProductDefinition
  selection: ProductSelection
  overview: ShowroomOverview
  collection: readonly ProductDefinition[]
}

const handoffDuration = 160
// Beside the centre aisle, in the gap between the front and rear display islands.
const characterSpawn: CharacterSpawn = { position: [-1.25, 0, 0.4], yaw: 0.35 }

export default function NexTechShowroom({ products }: { products: readonly ProductDefinition[] }) {
  const character = useCharacterAsset(nexTechCharacterUrl)
  const [locomotion, setLocomotion] = useState<LocomotionState>('stationary')
  const [inspection, setInspection] = useState<Inspection | null>(null)
  const [handoff, setHandoff] = useState<Inspection | null>(null)
  const pendingSelection = useRef<ProductSelection | null>(null)
  const [restoredOverview, setRestoredOverview] = useState<ShowroomOverview | null>(null)
  const [selectedLocation, setSelectedLocation] = useState<string | null>(null)
  const [mode, setMode] = useState<ShowroomCameraMode>('overview')
  const [readyCollection, setReadyCollection] = useState<readonly ProductDefinition[] | null>(null)
  const productsReady = readyCollection === products
  const reducedMotion = useSyncExternalStore(subscribeMotion, () => motionPreference.matches)
  const [productStatus, setProductStatus] = useState('')
  const [available, setAvailable] = useState<ProductSelection[]>([])
  const selected = available.find(item => item.displayLocationId === selectedLocation) ?? null
  const [hovered, setHovered] = useState<ProductSelection | null>(null)
  const [requested, setRequested] = useState<ProductSelection | null>(null)
  const [cameraStatus, setCameraStatus] = useState('')
  const closeUp = productsReady && requested && available.includes(requested) ? requested : null
  const fading = handoff?.collection === products ? handoff : null
  const cameraBusy = mode !== 'overview' || !!requested
  const stageMode = mode === 'overview' && closeUp ? 'approaching' : mode
  const canSelect = !cameraBusy && !fading
  const closeUpName = productCatalogue.find(product => product.id === requested?.productId)?.name
  const cancelButton = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  const productMenu = useRef<HTMLElement>(null)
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
    if (product && pendingSelection.current) return
    pendingSelection.current = product
    setSelectedLocation(product?.displayLocationId ?? null)
    setCameraStatus('')
    setHovered(null)
    setRequested(product)
    setHandoff(null)
  }, [])
  const onUnavailable = useCallback((message: string, retain?: ProductSelection) => {
    restoreFocus.current = !retain
    pendingSelection.current = retain ?? null
    setRequested(retain ?? null)
    setCameraStatus(message)
  }, [])
  const cancel = useCallback(() => {
    restoreFocus.current = true
    pendingSelection.current = null
    setRequested(null)
    setHandoff(null)
    setHovered(null)
  }, [])

  const onArrival = useCallback((selection: ProductSelection, overview: ShowroomOverview) => {
    if (pendingSelection.current !== selection) return
    const source = selection.collection === 'premium' ? products : productCatalogue
    const product = source.find(item => item.id === selection.productId)
    if (product) setHandoff({ product, selection, overview, collection: products })
  }, [products])

  useEffect(() => {
    if (!fading) return
    const timer = window.setTimeout(() => {
      if (pendingSelection.current !== fading.selection) return
      pendingSelection.current = null
      setRequested(null)
      setHandoff(null)
      setMode('overview')
      setInspection(fading)
    }, reducedMotion ? 0 : handoffDuration)
    return () => window.clearTimeout(timer)
  }, [fading, reducedMotion])

  const returnToShowroom = useCallback(() => {
    if (!inspection) return
    restoreFocus.current = true
    setRestoredOverview(inspection.overview)
    setSelectedLocation(inspection.selection.displayLocationId)
    setInspection(null)
  }, [inspection])

  // A collection change invalidates the displayed variant. Return to the saved
  // overview and resolve the same display location when the new collection loads.
  if (inspection && inspection.collection !== products) {
    setRestoredOverview(inspection.overview)
    setSelectedLocation(inspection.selection.displayLocationId)
    setInspection(null)
  }

  useLayoutEffect(() => {
    if (requested) cancelButton.current?.focus({ preventScroll: true })
    else if (!inspection && productsReady && mode === 'overview' && restoreFocus.current) {
      productMenu.current?.focus()
      restoreFocus.current = false
    }
  }, [inspection, mode, productsReady, requested])

  useEffect(() => {
    if (inspection || (!selected && !cameraBusy)) return
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      if (mode === 'returning') return
      if (requested) cancel()
      else setSelectedLocation(null)
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [cameraBusy, cancel, inspection, mode, requested, selected])

  function reset() {
    setRestoredOverview(null)
    setHovered(null)
    setView('aisle')
    setRevision(value => value + 1)
  }
  if (inspection) return <ProductViewer product={inspection.product} onReturnToShowroom={returnToShowroom} />

  return (
    <section className="zone-view" aria-labelledby="zone-title">
      <h1 id="zone-title">NexTech Showroom</h1>
      <ZoneBoundary>
        <div className="zone-stage" data-camera-mode={stageMode} data-selection-locked={!canSelect} data-product-hovered={canSelect && !!hoveredName}>
          {images ? <Canvas frameloop="demand" dpr={[1, 1.5]} shadows="percentage"
            camera={{ fov: 64, near: 0.08, far: 60 }}
            gl={{ toneMapping: NeutralToneMapping, toneMappingExposure: 1 }}
            fallback={<ShowroomFallback />}>
            <NexTechZone images={images} />
            {character?.asset && <PlayerCharacter asset={character.asset} spawn={characterSpawn} locomotion={locomotion} />}
            <ShowroomProducts products={products} onReady={setReadyCollection} onStatus={setProductStatus}
              onAvailable={setAvailable} onHover={setHovered} onSelect={onSelect} />
            <ShowroomCamera view={view} revision={revision} closeUp={closeUp} collection={products}
              reducedMotion={reducedMotion} restoredOverview={restoredOverview} onMode={setMode} onArrival={onArrival} onUnavailable={onUnavailable} />
          </Canvas> : <p className="zone-message" role="status">Loading showroom materials…</p>}
          {canSelect && hoveredName && <span className="zone-product-hint" aria-hidden="true">{hoveredName}</span>}
          {fading && <div className="zone-inspection-fade" aria-hidden="true" />}
        </div>
        {character?.failed && <p role="status">The showroom character could not load.</p>}
        {productStatus && <p role="status">{productStatus}</p>}
        {images && (!images.marble || !images.metal) && <p role="status">
          Using a simplified finish for {[
            !images.marble && 'marble', !images.metal && 'titanium',
          ].filter(Boolean).join(' and ')}. Reopen the showroom to retry.
        </p>}
        <div className="zone-controls">
          <p>Click or tap to inspect · Drag to orbit · Scroll or pinch to zoom</p>
          <label>Viewpoint
            <select disabled={cameraBusy || !!closeUp} value={view} onChange={event => {
              setHovered(null)
              setRestoredOverview(null)
              setView(event.target.value as Viewpoint)
            }}>
              {(Object.keys(viewpoints) as Viewpoint[]).map(key =>
                <option key={key} value={key}>{viewpoints[key].label}</option>)}
            </select>
          </label>
          <button type="button" disabled={cameraBusy || !!closeUp} onClick={reset}>Reset view</button>
          {import.meta.env.DEV && character?.asset && <label>Character animation
            <select value={locomotion} onChange={event => setLocomotion(event.target.value as LocomotionState)}>
              <option value="stationary">Stationary</option>
              <option value="walking">Walk</option>
              <option value="running">Run</option>
            </select>
          </label>}
        </div>
        <div className="zone-controls zone-selection">
          {available.length > 0 && <details className="zone-product-menu">
            <summary ref={productMenu}>Choose a product</summary>
            <div>
              {available.map(item => (
                <button key={item.displayLocationId} type="button" disabled={!canSelect} aria-pressed={selected === item}
                  onClick={() => onSelect(item)}>
                  {productCatalogue.find(product => product.id === item.productId)?.name}
                </button>
              ))}
            </div>
          </details>}
          {(requested || mode === 'returning') && <div className="zone-selection-panel">
            <span role="status">{mode === 'returning' ? 'Returning to showroom…'
              : fading || !productsReady ? `Opening ${closeUpName}…` : `Approaching ${closeUpName}…`}</span>
            {requested && <button ref={cancelButton} type="button" onClick={cancel}>Cancel</button>}
          </div>}
        </div>
        {cameraStatus && <p role="status">{cameraStatus}</p>}
      </ZoneBoundary>
    </section>
  )
}
