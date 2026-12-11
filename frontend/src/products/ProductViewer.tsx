import { Component, lazy, Suspense, useCallback, useEffect, useReducer, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import type { InspectionMode } from './InspectionCamera'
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

type Action = 'inspect' | 'exit' | 'transitionEnd'

function advanceMode(mode: InspectionMode, action: Action): InspectionMode {
  if (action === 'inspect' && mode === 'display') return 'entering'
  if (action === 'exit' && mode === 'inspection') return 'exiting'
  if (action === 'transitionEnd' && mode === 'entering') return 'inspection'
  if (action === 'transitionEnd' && mode === 'exiting') return 'display'
  return mode
}

const instructions: Record<InspectionMode, string> = {
  display: 'Select the headphones to inspect them.',
  entering: 'Entering inspection…',
  inspection: 'Drag to orbit · Scroll or pinch to zoom',
  exiting: 'Returning to display…',
}

export default function ProductViewer() {
  const [mode, dispatch] = useReducer(advanceMode, 'display')
  const [ready, setReady] = useState(false)
  const [hovering, setHovering] = useState(false)
  const [reset, setReset] = useState(0)
  const [rotating, setRotating] = useState(false)
  const gesture = useRef({ x: 0, y: 0, dragging: false })
  const inspectButton = useRef<HTMLButtonElement>(null)
  const exitButton = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  const reducedMotion = useSyncExternalStore(subscribeMotion, () => motionPreference.matches)
  const onReady = useCallback(() => setReady(true), [])
  const stopRotation = useCallback(() => setRotating(false), [])
  const onTransitionEnd = useCallback(() => dispatch('transitionEnd'), [])

  const inspect = useCallback(() => {
    restoreFocus.current = true
    setHovering(false)
    dispatch('inspect')
  }, [])

  const selectModel = useCallback(() => {
    if (!gesture.current.dragging) inspect()
  }, [inspect])

  const exit = useCallback(() => {
    restoreFocus.current = true
    stopRotation()
    dispatch('exit')
  }, [stopRotation])

  useEffect(() => {
    if (mode !== 'inspection') return
    function handleKey(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault()
        exit()
      }
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [exit, mode])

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
    <section className="product" aria-labelledby="product-title" data-mode={mode}>
      <header className="product-info" data-active={panelVisible}>
        <p className="product-label">Product Experience</p>
        <h1 id="product-title">White Wireless Headphones</h1>
      </header>
      <ViewerBoundary>
        <div className="product-stage" data-hovered={hovering && mode === 'display'}
          onPointerDownCapture={startGesture}
          onPointerMoveCapture={trackGesture}
          onPointerCancelCapture={() => { gesture.current.dragging = true }}
          onPointerLeave={event => {
            if (event.buttons) gesture.current.dragging = true
            setHovering(false)
          }}>
          <Suspense fallback={null}>
            <ProductScene mode={mode} reset={reset} rotating={rotating && !reducedMotion}
              reducedMotion={reducedMotion} onReady={onReady} onInteract={stopRotation}
              onSelect={selectModel} onHover={setHovering} onTransitionEnd={onTransitionEnd} />
          </Suspense>
          {!ready && <p className="viewer-message" role="status">Loading headphones…</p>}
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
                <button disabled={mode !== 'inspection'}
                  onClick={() => { stopRotation(); setReset(value => value + 1) }}>
                  Reset Camera
                </button>
                <button disabled={mode !== 'inspection' || reducedMotion} aria-pressed={rotating && !reducedMotion}
                  title={reducedMotion ? 'Disabled by your reduced-motion preference' : undefined}
                  onClick={() => setRotating(value => !value)}>Auto-rotate</button>
                <button ref={exitButton} className="product-primary"
                  aria-disabled={mode === 'exiting'} onClick={() => { if (mode === 'inspection') exit() }}>
                  Exit Inspection
                </button>
              </>
            )}
          </div>
        </div>
      </ViewerBoundary>
    </section>
  )
}
