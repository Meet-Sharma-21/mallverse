import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import ProductViewer from '../products/ProductViewer'
import type { ProductDefinition } from '../products/types'
import { galleryAngles } from './studioImages'
import './gallery.css'

function isolateGallery(element: HTMLElement) {
  const background: HTMLElement[] = []
  for (let node: HTMLElement | null = element; node?.parentElement && node !== document.body; node = node.parentElement) {
    for (const sibling of node.parentElement.children) {
      if (sibling !== node && sibling instanceof HTMLElement && !sibling.inert) {
        sibling.inert = true
        background.push(sibling)
      }
    }
  }
  return background
}

// Keep the same gallery and WebGL context when expanding. Browsers without
// element fullscreen use the same layout in a viewport-sized modal.
function useGalleryScreen() {
  const root = useRef<HTMLDivElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const [expanded, setExpanded] = useState(false)

  useEffect(() => {
    const sync = () => setExpanded(document.fullscreenElement === root.current)
    document.addEventListener('fullscreenchange', sync)
    return () => document.removeEventListener('fullscreenchange', sync)
  }, [])

  useLayoutEffect(() => {
    const element = root.current
    if (!expanded || !element) return
    const background = isolateGallery(element)
    const previous = document.documentElement.style.overflow
    document.documentElement.style.overflow = 'hidden'
    const button = toggle.current
    button?.focus({ preventScroll: true })
    return () => {
      for (const sibling of background) sibling.inert = false
      document.documentElement.style.overflow = previous
      button?.focus({ preventScroll: true })
    }
  }, [expanded])

  function changeScreen() {
    if (expanded && document.fullscreenElement === root.current) {
      void document.exitFullscreen().catch(() => setExpanded(false))
    } else {
      if (!expanded && document.fullscreenEnabled) void root.current?.requestFullscreen().catch(() => {})
      setExpanded(!expanded)
    }
  }

  return { root, toggle, expanded, changeScreen }
}

function Photo({ src, label, onStep }: { src: string; label: string; onStep: (step: number) => void }) {
  const [zoom, setZoom] = useState(false)
  const [failed, setFailed] = useState(false)
  const origin = useRef({ x: 50, y: 50 })
  const gesture = useRef({ startX: 0, startY: 0, x: 0, y: 0, moved: false })
  const photo = useRef<HTMLImageElement>(null)
  function focus(x: number, y: number) {
    const limit = (n: number) => Math.min(100, Math.max(0, n))
    origin.current = { x: limit(x), y: limit(y) }
    if (photo.current) photo.current.style.transformOrigin = `${origin.current.x}% ${origin.current.y}%`
  }
  function pan(event: PointerEvent<HTMLButtonElement>) {
    const target = event.currentTarget
    if (!event.isPrimary || !target.hasPointerCapture(event.pointerId)) return
    const drag = gesture.current
    const dx = event.clientX - drag.startX
    const dy = event.clientY - drag.startY
    if (Math.hypot(dx, dy) > 6) drag.moved = true
    if (zoom) focus(drag.x - dx * 100 / target.clientWidth, drag.y - dy * 100 / target.clientHeight)
  }
  if (failed) return <p role="alert">This angle is unavailable. Choose another view.</p>
  return <button type="button" className="gallery-photo" aria-label={zoom ? 'Zoom out' : 'Zoom in'} data-zoom={zoom}
    onPointerDown={event => {
      if (!event.isPrimary) return
      event.currentTarget.setPointerCapture(event.pointerId)
      gesture.current = { startX: event.clientX, startY: event.clientY, ...origin.current, moved: false }
    }}
    onPointerMove={pan}
    onPointerUp={event => {
      if (!event.isPrimary || zoom) return
      const dx = event.clientX - gesture.current.startX
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(event.clientY - gesture.current.startY)) {
        onStep(dx < 0 ? 1 : -1)
      }
    }}
    onClick={event => {
      if (event.detail && gesture.current.moved) return
      const rect = event.currentTarget.getBoundingClientRect()
      const icon = event.clientX > rect.right - 64 && event.clientY > rect.bottom - 64
      if (event.detail && !zoom && !icon) focus((event.clientX - rect.x) / rect.width * 100, (event.clientY - rect.y) / rect.height * 100)
      else focus(50, 50)
      setZoom(!zoom)
    }}
    onKeyDown={event => {
      if (!zoom) return
      const { x, y } = origin.current
      if (event.key === 'Escape') setZoom(false)
      else if (event.key === 'ArrowLeft') focus(x - 10, y)
      else if (event.key === 'ArrowRight') focus(x + 10, y)
      else if (event.key === 'ArrowUp') focus(x, y - 10)
      else if (event.key === 'ArrowDown') focus(x, y + 10)
      else return
      event.preventDefault()
    }}>
    <img ref={photo} src={src} alt={label} draggable={false} onError={() => setFailed(true)} />
    <span className="gallery-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6M6.5 10h7"/>{!zoom && <path d="M10 6.5v7"/>}</svg>
    </span>
  </button>
}

export function ProductGallery({ product, name }: { product: ProductDefinition; name: string }) {
  const angles = galleryAngles(product)
  const [index, setIndex] = useState(0)
  const [inspecting, setInspecting] = useState(false)
  const { root, toggle, expanded, changeScreen } = useGalleryScreen()
  const current = angles[index]
  // Enter the orbit from the selected photographic angle. Local candidates
  // have their own coordinate systems and keep their preview camera.
  const model = !product.localPreview && current?.azimuth !== undefined
    ? { ...product, camera: { ...product.camera, inspectionAzimuthDegrees: current.azimuth } } : product
  function step(delta: number) {
    if (!angles.length) return
    const target = (index + delta + angles.length) % angles.length
    setIndex(target)
    root.current?.querySelectorAll<HTMLButtonElement>('.gallery-rail button')[target]?.focus({ preventScroll: true })
  }
  const showPhoto = (i: number) => { setIndex(i); setInspecting(false) }

  return <div className="gallery" ref={root} role={expanded ? 'dialog' : 'region'} aria-modal={expanded || undefined}
    aria-label={name + ' gallery'} data-expanded={expanded}
    onKeyDown={event => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
      if (event.key === 'Escape' && expanded) {
        event.preventDefault()
        changeScreen()
      } else if (!inspecting && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        event.preventDefault()
        step(event.key === 'ArrowRight' ? 1 : -1)
      }
    }}>
    <div className="gallery-rail" role="group" aria-label="Product views">
      {angles.map(({ url, title }, i) => <button type="button" key={url} aria-label={title}
        aria-pressed={!inspecting && i === index} onClick={() => showPhoto(i)}>
        <img src={url} alt="" width="76" height="76" />
      </button>)}
      <button type="button" className="gallery-orbit" aria-label="Inspect in 3D" aria-pressed={inspecting}
        onClick={() => setInspecting(true)}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 2 22 7.5V17L12 22 2 17V7.5ZM2 7.5 12 13l10-5.5M12 13v9M7 5l10 5.25"/>
        </svg>
        3D · 360°
      </button>
    </div>
    <div className="gallery-stage">
      {inspecting ? <ProductViewer product={model} onExitGallery={() => {
        showPhoto(index)
        root.current?.querySelectorAll('button')[index]?.focus({ preventScroll: true })
      }} /> : current ? <>
        <Photo key={current.url} src={current.url} label={name + ' · ' + current.title} onStep={step} />
        <span className="gallery-count" aria-live="polite">
          {String(index + 1).padStart(2, '0')} / {String(angles.length).padStart(2, '0')}
          <span>{current.title}</span>
        </span>
      </> : <p>Studio images unavailable</p>}
      <button type="button" className="gallery-icon gallery-screen" ref={toggle}
        onClick={changeScreen} aria-label={expanded ? 'Exit fullscreen' : 'View fullscreen'}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d={expanded ? 'M9 3v6H3m12-6v6h6M9 21v-6H3m12 6v-6h6' : 'M3 9V3h6m12 6V3h-6M3 15v6h6m12-6v6h-6'} />
        </svg>
      </button>
    </div>
  </div>
}
