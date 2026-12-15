import { Box3, MathUtils, Ray, Vector3, type PerspectiveCamera } from 'three'
import {
  createPlayerView, playerCameraNear, thirdPersonFov,
  type createPlayerLook, type PlayerPerspective, type PlayerTransform,
} from './playerCamera'

type CameraObstacles = {
  refresh: () => boolean
  distance: (pivot: Vector3, back: Vector3, desired: number, aspect: number) => number
}

const nearPlaneTangent = Math.tan(MathUtils.degToRad(thirdPersonFov / 2))

export function createCameraClearance() {
  const ray = new Ray()
  const hit = new Vector3()
  const padded = new Box3()
  return (boxes: readonly Box3[], pivot: Vector3, back: Vector3, desired: number, aspect: number) => {
    ray.set(pivot, back)
    // Bound the near plane by a sphere, with room for edge clearance.
    const padding = 0.055 + playerCameraNear * Math.hypot(1, nearPlaneTangent, nearPlaneTangent * aspect)
    let limit = desired
    for (const box of boxes) {
      if (box.isEmpty()) continue
      padded.copy(box).expandByScalar(padding)
      if (padded.containsPoint(pivot)) return 0
      if (ray.intersectBox(padded, hit)) limit = Math.min(limit, Math.max(0, pivot.distanceTo(hit) - 0.005))
    }
    return limit
  }
}

export function followPlayer(camera: PerspectiveCamera, target: Vector3,
  transform: PlayerTransform, perspective: PlayerPerspective, look: ReturnType<typeof createPlayerLook>,
  obstacles?: CameraObstacles, restoredDistance?: number,
) {
  const view = createPlayerView()
  let lastLook = restoredDistance === undefined ? undefined : look.read()
  let lastX = transform.position[0], lastZ = transform.position[2]
  let lastAspect = camera.aspect
  let distance = restoredDistance
  let limit = distance ?? 0
  // The previous camera may already have been pulled in. Preserve its exact
  // position while products stream back, then resume easing on the next input.
  let pinned = restoredDistance !== undefined
  if (pinned) obstacles?.refresh()

  return (delta: number, reducedMotion: boolean) => {
    const settings = look.read()
    const [x, , z] = transform.position
    const moved = settings !== lastLook || x !== lastX || z !== lastZ
    lastX = x
    lastZ = z
    const resized = camera.aspect !== lastAspect
    const obstaclesChanged = obstacles?.refresh()
    const changed = moved || resized || obstaclesChanged
    if (moved || resized) pinned = false
    lastLook = settings
    lastAspect = camera.aspect
    if (changed) {
      const { pivot, back } = view.prepare(transform, perspective, settings)
      limit = obstacles?.distance(pivot, back, settings.orbitDistance, camera.aspect) ?? 0
    }
    if (pinned && distance !== undefined && limit >= distance - 1e-6) return false
    if (!changed && distance === limit) return false
    if (distance === undefined || limit <= distance || reducedMotion) distance = limit
    else {
      distance = MathUtils.lerp(distance, limit, 1 - Math.exp(-11 * Math.min(delta, 1 / 30)))
      if (limit - distance < 0.002) distance = limit
    }
    view.apply(camera, target, perspective, distance)
    return !pinned && distance !== limit
  }
}
