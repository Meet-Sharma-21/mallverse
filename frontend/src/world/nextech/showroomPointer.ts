import { Quaternion, Raycaster, Vector2, Vector3, type Camera } from 'three'
import { cameraDragThreshold } from '../../player/playerCameraInput'
import type { ProductSelection } from './productSelection'

export function bindShowroomPointer(canvas: HTMLCanvasElement, getCamera: () => Camera,
  pick: (ray: Raycaster) => ProductSelection | null,
  onHover: (product: ProductSelection | null) => void,
  onSelect: (product: ProductSelection) => void,
  canPick: () => boolean,
  walkingView: () => boolean,
) {
  const ray = new Raycaster()
  const ndc = new Vector2()
  const startPosition = new Vector3()
  const startRotation = new Quaternion()
  let gesture: { id: number; x: number; y: number; product: ProductSelection } | undefined
  let hoverFrame = 0

  function hit(x: number, y: number) {
    if (!canPick()) return null
    const rect = canvas.getBoundingClientRect()
    if (!rect.width || !rect.height || x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return null
    ndc.set((x - rect.left) / rect.width * 2 - 1, 1 - (y - rect.top) / rect.height * 2)
    const camera = getCamera()
    camera.updateWorldMatrix(true, false)
    ray.layers.mask = camera.layers.mask
    ray.setFromCamera(ndc, camera)
    return pick(ray)
  }

  function clearHover() {
    if (hoverFrame) cancelAnimationFrame(hoverFrame)
    hoverFrame = 0
    onHover(null)
  }

  function cancel() {
    gesture = undefined
    clearHover()
  }

  function down(event: PointerEvent) {
    cancel()
    if (!event.isPrimary || event.button !== 0) return
    const product = hit(event.clientX, event.clientY)
    if (!product) return
    const camera = getCamera()
    startPosition.copy(camera.position)
    startRotation.copy(camera.quaternion)
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, product }
  }

  function moved(event: PointerEvent) {
    return !!gesture && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > cameraDragThreshold
  }

  function move(event: PointerEvent) {
    if (gesture?.id === event.pointerId && moved(event)) cancel()
    if (!canPick() || event.buttons || event.pointerType !== 'mouse') return
    if (hoverFrame) cancelAnimationFrame(hoverFrame)
    hoverFrame = requestAnimationFrame(() => {
      hoverFrame = 0
      onHover(hit(event.clientX, event.clientY))
    })
  }

  function up(event: PointerEvent) {
    const camera = getCamera()
    if (gesture?.id === event.pointerId && event.button === 0 && !moved(event) &&
      (walkingView() || camera.position.distanceToSquared(startPosition) < 1e-12) &&
      camera.quaternion.angleTo(startRotation) < 1e-6) {
      const product = hit(event.clientX, event.clientY)
      if (product === gesture.product) onSelect(product)
    }
    gesture = undefined
    if (event.pointerType === 'mouse') move(event)
  }

  const listeners = new AbortController()
  const { signal } = listeners
  canvas.addEventListener('pointerdown', down, { signal })
  canvas.addEventListener('pointermove', move, { signal })
  canvas.addEventListener('pointerup', up, { signal })
  canvas.addEventListener('pointercancel', cancel, { signal })
  canvas.addEventListener('lostpointercapture', event => {
    if (gesture?.id === event.pointerId) cancel()
  }, { signal })
  canvas.addEventListener('pointerleave', cancel, { signal })
  // OrbitControls captures the first touch, but another finger may land outside the canvas.
  canvas.ownerDocument.addEventListener('pointerdown', event => {
    if (!event.isPrimary) cancel()
  }, { signal, capture: true })
  canvas.addEventListener('wheel', cancel, { signal, passive: true })

  return () => {
    listeners.abort()
    cancel()
  }
}
