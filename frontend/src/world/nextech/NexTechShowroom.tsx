import { Component, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Canvas, useThree } from '@react-three/fiber'
import { NeutralToneMapping } from 'three'
import { formatStoreStatusLabel, useCommerce } from '../../commerce/index.ts'
import { lightShowroom } from './lighting'
import { buildShowroom } from './architecture'
import { viewpoints, type Viewpoint } from './layout'
import { loadSurfaceImages, type SurfaceImages } from './surfaceMaps'
import { productCatalogue } from '../../products/catalog'
import ProductViewer from '../../products/ProductViewer'
import type { ProductDefinition } from '../../products/types'
import type { ProductSelection } from './productSelection'
import { ShowroomProducts } from './ShowroomProducts'
import { ShowroomCamera, type ShowroomCameraMode, type ShowroomViewSnapshot } from './ShowroomCamera'
import { ShowroomMovement } from './ShowroomMovement'
import { createPlayerLocomotion } from '../../player/playerLocomotion'
import { PlayerTouchControls } from '../../player/PlayerTouchControls'
import { PlayerCharacter } from '../../player/PlayerCharacter'
import { nexTechCharacterUrl, useCharacterAsset } from '../../player/characterAsset'
import type { LocomotionState } from '../../player/characterAnimation'
import { createPlayerLook, perspectives, type PlayerTransform, type ShowroomPerspective } from '../../player/playerCamera'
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
  origin: ShowroomViewSnapshot
  collection: readonly ProductDefinition[]
}

const handoffDuration = 160
// Beside the centre aisle, in the gap between the front and rear display islands.
const characterSpawn: PlayerTransform = { position: [-1.25, 0, 0.4], yaw: 0.35 }
const perspectiveLabels = {
  'first-person': 'First Person (FPP)',
  'third-person': 'Third Person (TPP)',
  overview: 'Showroom Overview',
} as const

export default function NexTechShowroom({ products }: { products: readonly ProductDefinition[] }) {
  const { getProductView, getStore } = useCommerce()
  const character = useCharacterAsset(nexTechCharacterUrl)
  const [player] = useState(() => createPlayerLocomotion(characterSpawn))
  const [look] = useState(() => createPlayerLook(characterSpawn.yaw))
  const [perspective, setPerspective] = useState<ShowroomPerspective>('third-person')
  const [locomotion, setLocomotion] = useState<LocomotionState>('stationary')
  const [inspection, setInspection] = useState<Inspection | null>(null)
  const [handoff, setHandoff] = useState<Inspection | null>(null)
  const pendingSelection = useRef<ProductSelection | null>(null)
  const touchControls = useRef<HTMLDivElement>(null)
  const [restoredView, setRestoredView] = useState<ShowroomViewSnapshot | null>(null)
  useLayoutEffect(() => {
    if (restoredView) player.restore(restoredView.player)
  }, [player, restoredView])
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
  const movementEnabled = perspective !== 'overview' && canSelect && productsReady
  const resolveDisplayLabel = (productId: string | undefined) => {
    if (!productId) return undefined
    return getProductView(productId).name ?? products.find(product => product.id === productId)?.name
  }
  const closeUpName = resolveDisplayLabel(requested?.productId)
  const cancelButton = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  const productMenu = useRef<HTMLElement>(null)
  const hoveredName = resolveDisplayLabel(hovered?.productId)
  const hoveredCommerce = hovered ? getProductView(hovered.productId) : null
  const nextechStore = getStore('nextech')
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

  const onArrival = useCallback((selection: ProductSelection, origin: ShowroomViewSnapshot) => {
    if (pendingSelection.current !== selection) return
    const source = selection.collection === 'premium' ? products : productCatalogue
    const product = source.find(item => item.id === selection.productId)
    if (product) setHandoff({ product, selection, origin, collection: products })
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
    setRestoredView(inspection.origin)
    setPerspective(inspection.origin.perspective)
    setSelectedLocation(inspection.selection.displayLocationId)
    setInspection(null)
  }, [inspection])

  // A collection change invalidates the displayed variant. Return to the saved
  // overview and resolve the same display location when the new collection loads.
  if (inspection && inspection.collection !== products) {
    setRestoredView(inspection.origin)
    setPerspective(inspection.origin.perspective)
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

  const changePerspective = useCallback((next: ShowroomPerspective) => {
    setPerspective(next)
    setRestoredView(null)
    setHovered(null)
  }, [])

  useEffect(() => {
    if (inspection || cameraBusy) return
    function cyclePerspective(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.metaKey ||
        event.ctrlKey || event.altKey || event.key.toLowerCase() !== 'v') return
      const target = event.target
      if (target instanceof Element && target.closest('input, select, textarea, button, [contenteditable]:not([contenteditable="false"])')) return
      event.preventDefault()
      changePerspective(perspectives[(perspectives.indexOf(perspective) + 1) % perspectives.length])
    }
    window.addEventListener('keydown', cyclePerspective)
    return () => window.removeEventListener('keydown', cyclePerspective)
  }, [cameraBusy, changePerspective, inspection, perspective])

  function reset() {
    setRestoredView(null)
    setHovered(null)
    if (perspective === 'overview') setView('aisle')
    else look.reset(player.transform.yaw)
    setRevision(value => value + 1)
  }
  if (inspection) return <ProductViewer product={inspection.product} onReturnToShowroom={returnToShowroom} />

  return (
    <section className="zone-view" aria-labelledby="zone-title">
      <h1 id="zone-title">NexTech Showroom</h1>
      <ZoneBoundary>
        <div className="zone-stage" data-camera-mode={stageMode} data-perspective={perspective}
          data-selection-locked={!canSelect} data-product-hovered={canSelect && !!hoveredName}>
          {images ? <Canvas frameloop="demand" dpr={[1, 1.5]} shadows="percentage"
            camera={{ fov: 64, near: 0.08, far: 60 }}
            gl={{ toneMapping: NeutralToneMapping, toneMappingExposure: 1 }}
            fallback={<ShowroomFallback />}>
            <NexTechZone images={images} />
            <ShowroomMovement player={player} look={look} pending={pendingSelection}
              enabled={movementEnabled} perspective={perspective} touchControls={touchControls} />
            {character?.asset && <PlayerCharacter asset={character.asset} player={player}
              preview={import.meta.env.DEV && perspective === 'overview' ? locomotion : undefined} />}
            <ShowroomProducts products={products} onReady={setReadyCollection} onStatus={setProductStatus}
              onAvailable={setAvailable} onHover={setHovered} onSelect={onSelect} />
            <ShowroomCamera view={view} revision={revision} closeUp={closeUp} collection={products}
              perspective={perspective} player={player.transform} look={look} reducedMotion={reducedMotion}
              restoredView={restoredView} onMode={setMode} onArrival={onArrival} onUnavailable={onUnavailable} />
          </Canvas> : <p className="zone-message" role="status">Loading showroom materials…</p>}
          <PlayerTouchControls controlsRef={touchControls} enabled={movementEnabled} />
          {canSelect && hoveredName && (
            <span className="zone-product-hint" aria-hidden="true">
              {hoveredName}{hoveredCommerce?.priceLabel ? ` · ${hoveredCommerce.priceLabel}` : ''}
            </span>
          )}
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
          <p>Click or tap to inspect · Drag to {perspective === 'first-person' ? 'look' : 'orbit'}
            {perspective !== 'first-person' && ' · Scroll or pinch to zoom'} · V switches camera
            {perspective !== 'overview' && <>
              <span className="zone-keyboard-help"> · WASD or arrows to move · Shift to sprint</span>
              <span className="zone-touch-help"> · Use the joystick to move · Hold Sprint to run</span>
            </>}</p>
          <label>Camera
            <select value={perspective} disabled={cameraBusy} onChange={event =>
              changePerspective(event.target.value as ShowroomPerspective)}>
              {perspectives.map(value => <option key={value} value={value}>{perspectiveLabels[value]}</option>)}
            </select>
          </label>
          {perspective === 'overview' && <label>Viewpoint
            <select disabled={cameraBusy || !!closeUp} value={view} onChange={event => {
              setHovered(null)
              setRestoredView(null)
              setView(event.target.value as Viewpoint)
            }}>
              {(Object.keys(viewpoints) as Viewpoint[]).map(key =>
                <option key={key} value={key}>{viewpoints[key].label}</option>)}
            </select>
          </label>}
          <button type="button" disabled={cameraBusy || !!closeUp} onClick={reset}>Reset view</button>
          {import.meta.env.DEV && perspective === 'overview' && character?.asset && <label>Character animation
            <select value={locomotion} onChange={event => setLocomotion(event.target.value as LocomotionState)}>
              <option value="stationary">Stationary</option>
              <option value="walking">Walk</option>
              <option value="running">Run</option>
            </select>
          </label>}
        </div>
        <div className="zone-controls zone-selection">
          {nextechStore && (
            <span className="zone-store-summary">
              {nextechStore.name} · Floor {nextechStore.floor.code} · {formatStoreStatusLabel(nextechStore.status)} · {nextechStore.published_product_count} products
            </span>
          )}
          {available.length > 0 && <details className="zone-product-menu">
            <summary ref={productMenu}>Choose a product</summary>
            <div>
              {available.map(item => {
                const commerce = getProductView(item.productId)
                const label = commerce.name ?? products.find(product => product.id === item.productId)?.name ?? item.productId
                const shortStock = commerce.stockKind === 'in_stock'
                  ? `In stock (${commerce.priceLabel ? commerce.priceLabel : 'available'})`
                  : commerce.stockKind === 'out_of_stock'
                    ? 'Out of stock'
                    : commerce.stockKind === 'stale'
                      ? 'Stale snapshot'
                      : null
                return (
                  <button key={item.displayLocationId} type="button" disabled={!canSelect} aria-pressed={selected === item}
                    onClick={() => onSelect(item)}>
                    {label}{commerce.priceLabel ? ` · ${commerce.priceLabel}` : ''}{shortStock && commerce.stockKind !== 'in_stock' ? ` · ${shortStock}` : ''}
                  </button>
                )
              })}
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
