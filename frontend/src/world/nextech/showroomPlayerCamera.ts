import { Box3, type Vector3, type Object3D, type PerspectiveCamera, type Scene } from 'three'
import {
  characterPlacementName,
  type createPlayerLook, type PlayerPerspective, type PlayerTransform,
} from '../../player/playerCamera'
import { architectureBounds, type ProductCameraPose } from './productCamera'

import { createCameraClearance, followPlayer } from '../../player/playerCameraFollow'

function createObstacles(scene: Scene) {
  // Both groups are scene roots. Walking shouldn't traverse the rig and the architecture each frame.
  const isRoom = (child: Object3D) => child.name === 'NexTech'
  const isDisplays = (child: Object3D) => child.name === 'NexTech products'
  let previousRoom: Object3D | undefined
  let previousDisplays: Object3D | undefined
  let displayCount = -1
  let roomBounds: Box3[] = []
  let displayBounds: Box3[] = []
  const clearance = createCameraClearance()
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
      const limit = clearance(roomBounds, pivot, back, desired, aspect)
      return clearance(displayBounds, pivot, back, limit, aspect)
    },
  }
}

export function createShowroomPlayerView(camera: PerspectiveCamera, target: Vector3, scene: Scene,
  transform: PlayerTransform, perspective: PlayerPerspective, look: ReturnType<typeof createPlayerLook>,
  restored?: ProductCameraPose,
) {
  return followPlayer(camera, target, transform, perspective, look,
    perspective === 'third-person' ? createObstacles(scene) : undefined,
    restored?.position.distanceTo(restored.target))
}
