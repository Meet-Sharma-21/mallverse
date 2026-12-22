import { Component, lazy, Suspense, useCallback, useContext, useEffect, useId, useReducer, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { CustomerOverlay } from '../customerOverlay'
import { ProductDetailsPanel } from '../commerce/ProductDetailsPanel.tsx'
import { descriptorIdentity, type DefaultSkuCandidate } from '../commerce/productDetail.ts'
import type { InspectionProps } from './ProductScene'
import type { InspectionMode } from './InspectionCamera'
import type { ProductDefinition } from './types'
import './ProductViewer.css'

const ProductScene = lazy(() => import('./ProductScene'))
const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)')
function subscribeMotion(listener: () => void) {
  motionPreference.addEventListener('change', listener)
  return () => motionPreference.removeEventListener('change', listener)
}

function isModelLoadError(error: Error, product: ProductDefinition) {
  return error.message?.startsWith(`Could not load ${product.modelUrl}:`)
}

class ViewerBoundary extends Component<{ children: ReactNode; product: ProductDefinition; fromShowroom: boolean; onError: () => void }> {
  state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch() {
    this.props.onError()
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children

    // React Three Fiber prefixes loader errors with the requested URL.
    const message = isModelLoadError(error, this.props.product)
      ? `${this.props.product.name} could not load. ${this.props.fromShowroom ? 'Return to the showroom to try again.' : 'Choose another product or refresh to try again.'}`
      : 'The 3D viewer could not start. Enable WebGL 2 and hardware acceleration, then refresh.'
    return <p className="viewer-message" role="alert">{message}</p>
  }
}

type Action = 'inspect' | 'exit' | 'transitionEnd'

function advanceMode(mode: InspectionMode, action: Action): InspectionMode {
  if (action === 'inspect' && mode === 'display') return 'entering'
  if (action === 'exit' && mode === 'inspection') return 'exiting'
  if (action === 'transitionEnd' && mode === 'entering') return 'inspection'
  if (action === 'transitionEnd' && mode === 'exiting') return 'display'
  return mode
}

const instructions: Record<InspectionMode, string> = {
  display: 'Select the product to inspect it.',
  entering: 'Entering inspection…',
  inspection: 'Drag to orbit · Scroll or pinch to zoom',
  exiting: 'Returning to display…',
}

type ViewerProps = {
  product: ProductDefinition
  catalogueDefaultSku?: string
  catalogueDefault?: DefaultSkuCandidate
  onReturnToShowroom?: () => void
  onExitGallery?: () => void
  renderScene?: (props: InspectionProps) => ReactNode
  sceneFailed?: boolean
  active?: boolean
}

function EmbeddedScene({ render, options }: { render: NonNullable<ViewerProps['renderScene']>; options: InspectionProps }) {
  return render(options)
}

export default function ProductViewer(props: ViewerProps) {
  const { product } = props
  return <ProductViewerSession key={JSON.stringify([product.id, product.modelUrl])} {...props} />
}

function ProductViewerSession({ product, catalogueDefaultSku, catalogueDefault, onReturnToShowroom, onExitGallery, renderScene, sceneFailed, active = true }: ViewerProps) {
  const titleId = useId()
  const [mode, dispatch] = useReducer(advanceMode, onReturnToShowroom || onExitGallery ? 'inspection' : 'display')
  const [ready, setReady] = useState(false)
  const [hovering, setHovering] = useState(false)
  const [reset, setReset] = useState(0)
  const [rotating, setRotating] = useState(false)
  const overlay = useContext(CustomerOverlay)
  const gesture = useRef({ x: 0, y: 0, dragging: false })
  const inspectButton = useRef<HTMLButtonElement>(null)
  const returnButton = useRef<HTMLButtonElement>(null)
  const exitButton = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  const reducedMotion = useSyncExternalStore(subscribeMotion, () => motionPreference.matches)
  const onReady = useCallback(() => setReady(true), [])
  const markUnavailable = useCallback(() => setReady(false), [])
  const stopRotation = useCallback(() => setRotating(false), [])
  const onTransitionEnd = useCallback(() => {
    if (onReturnToShowroom && mode === 'exiting') onReturnToShowroom()
    else dispatch('transitionEnd')
  }, [mode, onReturnToShowroom])

  const inspect = useCallback(() => {
    restoreFocus.current = true
    setHovering(false)
    dispatch('inspect')
  }, [])

  const selectModel = useCallback(() => {
    if (!gesture.current.dragging) inspect()
  }, [inspect])

  const exit = useCallback(() => {
    if (onExitGallery) return onExitGallery()
    if (onReturnToShowroom && (!ready || sceneFailed)) {
      onReturnToShowroom()
      return
    }
    restoreFocus.current = !onReturnToShowroom
    stopRotation()
    dispatch('exit')
  }, [onExitGallery, onReturnToShowroom, ready, sceneFailed, stopRotation])

  useEffect(() => {
    if (!active || (mode !== 'inspection' && !(onReturnToShowroom && mode === 'exiting'))) return
    function handleKey(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open]')) {
        event.preventDefault()
        if (mode === 'inspection') exit()
      }
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [active, exit, mode, onReturnToShowroom])

  useEffect(() => { if (active) returnButton.current?.focus() }, [active])

  useEffect(() => {
    if (!restoreFocus.current) return
    const button = mode === 'display' ? inspectButton.current : mode === 'inspection' ? exitButton.current : null
    if (button) {
      button.focus({ preventScroll: true })
      restoreFocus.current = false
    }
  }, [mode])

  function startGesture(event: ReactPointerEvent) {
    if (event.isPrimary) {
      gesture.current = { x: event.clientX, y: event.clientY, dragging: false }
    } else {
      gesture.current.dragging = true
    }
  }

  function trackGesture(event: ReactPointerEvent) {
    const { x, y } = gesture.current
    if (event.buttons && Math.hypot(event.clientX - x, event.clientY - y) > 5) {
      gesture.current.dragging = true
      setHovering(false)
    }
  }

  const panelVisible = mode === 'entering' || mode === 'inspection'

  return (
    <section className={renderScene ? 'product product-embedded' : 'product'} aria-labelledby={onExitGallery ? undefined : titleId} aria-label={onExitGallery ? '3D inspection' : undefined} data-mode={mode} hidden={!active}>
      {!onExitGallery && <header className="product-info" data-active={panelVisible}>
        <p className="product-label">Product Experience</p>
        {active && <ProductDetailsPanel identity={descriptorIdentity(product)} fallbackName={product.name}
          titleId={titleId} model={product} declaredSku={catalogueDefaultSku} declaredDefault={catalogueDefault}
          enabled={mode !== 'exiting' && (panelVisible || catalogueDefaultSku !== undefined)} />}
        {onReturnToShowroom && <div className="product-actions product-return">
          <button ref={returnButton} type="button" className="product-primary" aria-disabled={mode === 'exiting'}
            onClick={() => { if (mode === 'inspection') exit() }}>Return to Showroom</button>
        </div>}
      </header>}
      <ViewerBoundary product={product} fromShowroom={!!onReturnToShowroom} onError={markUnavailable}>
        <div className="product-stage" data-reveal={!!(onReturnToShowroom || onExitGallery) && ready} data-hovered={hovering && mode === 'display'}
          onPointerDownCapture={startGesture}
          onPointerMoveCapture={trackGesture}
          onPointerCancelCapture={() => { gesture.current.dragging = true }}
          onPointerLeave={event => {
            if (event.buttons) gesture.current.dragging = true
            setHovering(false)
          }}>
          <Suspense fallback={null}>
            {renderScene ? (
              <EmbeddedScene render={renderScene} options={{
                product, mode, reset, active, rotating: rotating && !reducedMotion && !overlay, reducedMotion, onReady, onInteract: stopRotation,
                onSelect: selectModel, onHover: setHovering, onTransitionEnd,
              }} />
            ) : <ProductScene product={product} mode={mode} reset={reset} rotating={rotating && !reducedMotion && !overlay}
              reducedMotion={reducedMotion} onReady={onReady} onInteract={stopRotation}
              onSelect={selectModel} onHover={setHovering} onTransitionEnd={onTransitionEnd} />}
          </Suspense>
          {sceneFailed ? <p className="viewer-message" role="alert">{product.name} could not load. Return to NexTech to try again.</p>
            : !ready && <p className="viewer-message" role="status">Loading {product.name}…</p>}
        </div>
        <div className="product-toolbar">
          <p role="status">{instructions[mode]}</p>
          <div className="product-actions">
            {mode === 'display' || mode === 'entering' ? (
              <button ref={inspectButton} className="product-primary" disabled={!ready}
                aria-disabled={mode === 'entering'} onClick={() => { if (mode === 'display') inspect() }}>
                Inspect Product
              </button>
            ) : (
              <>
                <button disabled={!ready || sceneFailed || mode !== 'inspection'}
                  onClick={() => { stopRotation(); setReset(value => value + 1) }}>
                  Reset Camera
                </button>
                <button disabled={!ready || sceneFailed || mode !== 'inspection' || reducedMotion} aria-pressed={rotating && !reducedMotion && !overlay}
                  title={reducedMotion ? 'Disabled by your reduced-motion preference' : undefined}
                  onClick={() => setRotating(value => !value)}>Auto-rotate</button>
                {!onReturnToShowroom && !onExitGallery && <button ref={exitButton} className="product-primary"
                  aria-disabled={mode === 'exiting'} onClick={() => { if (mode === 'inspection') exit() }}>
                  Exit Inspection
                </button>}
              </>
            )}
          </div>
        </div>
      </ViewerBoundary>
    </section>
  )
}
