import { Vector2 } from 'three'
import type { PlayerPerspective } from './playerCamera'

export const cameraDragThreshold = 5

export type PlayerCameraInputOptions = {
  pointerLock?: () => boolean
  onPointerLockChange?: (locked: boolean) => void
}

export function bindPlayerCameraInput(canvas: HTMLCanvasElement, current: () => PlayerPerspective | null,
  rotate: (perspective: PlayerPerspective, x: number, y: number) => void, zoom: (factor: number) => void,
  options?: PlayerCameraInputOptions,
) {
  const controller = new AbortController()
  const { signal } = controller
  const pointers = new Map<number, Vector2>()
  let dragging = false
  let pinching = false

  function down(event: PointerEvent) {
    if (!current() || event.button !== 0 || pointers.size >= 2) return
    if (event.pointerType === 'mouse' && (document.pointerLockElement === canvas || options?.pointerLock?.())) {
      if (document.pointerLockElement === canvas) return
      try {
        void Promise.resolve(canvas.requestPointerLock?.()).catch(() => {
          options?.onPointerLockChange?.(false)
        })
      } catch {
        options?.onPointerLockChange?.(false)
      }
      // Locked mouse look uses relative movement instead of drag capture.
      return
    }
    pointers.set(event.pointerId, new Vector2(event.clientX, event.clientY))
    canvas.setPointerCapture(event.pointerId)
    pinching ||= pointers.size === 2
  }

  function move(event: PointerEvent) {
    const perspective = current()
    if (!perspective) return
    if (document.pointerLockElement === canvas) {
      const radiansPerPixel = 2.2 / Math.max(320, canvas.clientHeight)
      rotate(perspective, event.movementX * radiansPerPixel, event.movementY * radiansPerPixel)
      return
    }
    const point = pointers.get(event.pointerId)
    if (!point) return
    const { clientX: x, clientY: y } = event
    if (pinching) {
      if (perspective === 'third-person' && pointers.size === 2) {
        const other = [...pointers.entries()].find(([id]) => id !== event.pointerId)?.[1]
        if (other) {
          const before = point.distanceTo(other)
          const after = Math.hypot(x - other.x, y - other.y)
          if (before > 0 && after > 0) zoom(before / after)
        }
      }
      point.set(x, y)
      return
    }
    const dx = x - point.x, dy = y - point.y
    if (!dragging && Math.hypot(dx, dy) <= cameraDragThreshold) return
    dragging = true
    point.set(x, y)
    const radiansPerPixel = 2.6 / Math.max(320, canvas.clientHeight)
    rotate(perspective, dx * radiansPerPixel, dy * radiansPerPixel)
  }

  function release(event: PointerEvent) {
    pointers.delete(event.pointerId)
    if (!pointers.size) {
      dragging = false
      pinching = false
    }
  }

  function syncPointerLock() {
    const locked = document.pointerLockElement === canvas
    if (locked) {
      pointers.clear()
      dragging = false
      pinching = false
    }
    options?.onPointerLockChange?.(locked)
  }

  function handlePointerLockError() {
    options?.onPointerLockChange?.(false)
  }

  canvas.addEventListener('pointerdown', down, { signal })
  canvas.addEventListener('pointermove', move, { signal })
  canvas.addEventListener('pointerup', release, { signal })
  canvas.addEventListener('pointercancel', release, { signal })
  canvas.addEventListener('lostpointercapture', release, { signal })
  document.addEventListener('pointerlockchange', syncPointerLock, { signal })
  document.addEventListener('pointerlockerror', handlePointerLockError, { signal })
  canvas.addEventListener('wheel', event => {
    if (current() !== 'third-person') return
    event.preventDefault()
    const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? canvas.clientHeight : 1
    zoom(Math.exp(Math.max(-220, Math.min(220, event.deltaY * scale)) * 0.002))
  }, { signal, passive: false })

  return () => {
    controller.abort()
    for (const id of pointers.keys()) if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id)
    pointers.clear()
    if (document.pointerLockElement === canvas) {
      try { document.exitPointerLock?.() } catch { /* ignore */ }
    }
  }
}
