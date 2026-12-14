import { Box3, MathUtils, Ray, Vector3, type Object3D, type PerspectiveCamera, type Scene } from 'three'
import {
  characterPlacementName, createPlayerView, playerCameraNear, thirdPersonFov,
  type createPlayerLook, type PlayerPerspective, type PlayerTransform,
} from '../../player/playerCamera'
import { architectureBounds, type ProductCameraPose } from './productCamera'

const nearPlaneTangent = Math.tan(MathUtils.degToRad(thirdPersonFov / 2))

function createObstacles(scene: Scene) {
  // Both groups are scene roots. Walking shouldn't traverse the rig and the architecture each frame.
  const isRoom = (child: Object3D) => child.name === 'NexTech'
  const isDisplays = (child: Object3D) => child.name === 'NexTech products'
  let previousRoom: Object3D | undefined
  let previousDisplays: Object3D | undefined
  let displayCount = -1
  let roomBounds: Box3[] = []
  let displayBounds: Box3[] = []
  const ray = new Ray()
  const hit = new Vector3()
  const padded = new Box3()
  return {
    refresh() {
      const room = scene.children.find(isRoom)
      const displays = scene.children.find(isDisplays)
      const count = displays?.children.length ?? 0
      const roomChanged = room !== previousRoom
      const displaysChanged = displays !== previousDisplays || count !== displayCount
      if (roomChanged) {
        roomBounds = room ? architectureBounds(room, room.getObjectByName(characterPlacementName)) : []
        previousRoom = room
      }
      if (displaysChanged) {
        displayBounds = displays?.children.map(display => {
          display.updateWorldMatrix(true, true)
          return new Box3().setFromObject(display)
        }) ?? []
        previousDisplays = displays
        displayCount = count
      }
      return roomChanged || displaysChanged
    },
    distance(pivot: Vector3, back: Vector3, desired: number, aspect: number) {
      ray.set(pivot, back)
      // Bound the near plane by a sphere, with room for edge clearance.
      const padding = 0.055 + playerCameraNear * Math.hypot(1, nearPlaneTangent, nearPlaneTangent * aspect)
      function clip(boxes: Box3[], limit: number) {
        for (const box of boxes) {
          if (box.isEmpty()) continue
          padded.copy(box).expandByScalar(padding)
          if (padded.containsPoint(pivot)) return 0
          if (ray.intersectBox(padded, hit)) limit = Math.min(limit, Math.max(0, pivot.distanceTo(hit) - 0.005))
        }
        return limit
      }
      return clip(displayBounds, clip(roomBounds, desired))
    },
  }
}

export function createShowroomPlayerView(camera: PerspectiveCamera, target: Vector3, scene: Scene,
  transform: PlayerTransform, perspective: PlayerPerspective, look: ReturnType<typeof createPlayerLook>,
  restored?: ProductCameraPose,
) {
  const view = createPlayerView()
  const obstacles = perspective === 'third-person' ? createObstacles(scene) : null
  let lastLook = restored ? look.read() : undefined
  let lastX = transform.position[0], lastZ = transform.position[2]
  let lastAspect = camera.aspect
  let distance = restored?.position.distanceTo(restored.target)
  let limit = distance ?? 0
  // The previous camera may already have been pulled in. Preserve its exact
  // position while products stream back, then resume easing on the next input.
  let pinned = !!restored
  if (restored) obstacles?.refresh()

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
