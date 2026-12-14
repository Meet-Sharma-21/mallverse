import { Vector2 } from 'three'
import type { PlayerPerspective } from './playerCamera'

export const cameraDragThreshold = 5

export function bindPlayerCameraInput(canvas: HTMLCanvasElement, current: () => PlayerPerspective | null,
  rotate: (perspective: PlayerPerspective, x: number, y: number) => void, zoom: (factor: number) => void,
) {
  const controller = new AbortController()
  const { signal } = controller
  const pointers = new Map<number, Vector2>()
  let dragging = false
  let pinching = false

  function down(event: PointerEvent) {
    if (!current() || event.button !== 0 || pointers.size >= 2) return
    pointers.set(event.pointerId, new Vector2(event.clientX, event.clientY))
    canvas.setPointerCapture(event.pointerId)
    pinching ||= pointers.size === 2
  }

  function move(event: PointerEvent) {
    const point = pointers.get(event.pointerId)
    const perspective = current()
    if (!point || !perspective) return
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

  canvas.addEventListener('pointerdown', down, { signal })
  canvas.addEventListener('pointermove', move, { signal })
  canvas.addEventListener('pointerup', release, { signal })
  canvas.addEventListener('pointercancel', release, { signal })
  canvas.addEventListener('lostpointercapture', release, { signal })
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
  }
}
