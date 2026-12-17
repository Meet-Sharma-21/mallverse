import { Box3, Matrix4, Vector3, type Scene } from 'three'
import { defaultPlayerCollisionDimensions, type PlayerBoxBoundary } from '../../player/playerCollision'
import { exteriorLayout } from './layout'
import type { Point } from './surfaces'

export type ExteriorSolid = 'facade' | 'pier' | 'jamb' | 'divider' | 'closure' |
  'support' | 'planter' | 'seating' | 'canopy' | 'bench' | 'bollard' | 'path-light' | 'waste-bin' | 'wayfinding' | 'door'

export const exteriorZoneName = 'Mall Exterior'
export const exteriorLightingName = 'Exterior lighting'
const bodyHeight = defaultPlayerCollisionDimensions.height

export function createExteriorBoundaries(connectedPortal = false) {
  const player: PlayerBoxBoundary<ExteriorSolid | 'world-edge'>[] = []
  const camera: Box3[] = []
  function solid(kind: ExteriorSolid, bounds: Box3) {
    // Movement stops at the inner threshold. Keep the shell within camera
    // reach, plus a metre of margin, and omit the inaccessible rear façade.
    if (kind === 'facade' && bounds.max.z < exteriorLayout.entrance.innerZ - 6) return
    camera.push(bounds)
    if (bounds.max.y > 0 && bounds.min.y < bodyHeight) {
      player.push({ kind, min: bounds.min.toArray(), max: bounds.max.toArray() })
    }
  }
  const unit = new Box3(new Vector3(-0.5, -0.5, -0.5), new Vector3(0.5, 0.5, 0.5))
  return {
    box(kind: ExteriorSolid, transform: Matrix4, slices = 1) {
      // Split inclined beams along their local Y. This preserves usable space
      // under the branches and avoids the full beam footprint at body height.
      for (let i = 0; i < slices; i++) {
        const piece = unit.clone()
        piece.min.y = i / slices - 0.5
        piece.max.y = (i + 1) / slices - 0.5
        solid(kind, piece.applyMatrix4(transform))
      }
    },
    quad(kind: ExteriorSolid, a: Point, b: Point, c: Point, d: Point) {
      // Split long or diagonal panels along their horizontal span before taking
      // bounds. Overlapping 2 cm edges keep adjoining proxies watertight.
      const count = kind === 'facade' && Math.abs(a[0] - b[0]) > 0.01 && Math.abs(a[2] - b[2]) > 0.01
        ? Math.ceil(Math.hypot(b[0] - a[0], b[2] - a[2]) / 0.8) : 1
      const start = new Vector3(...a), end = new Vector3(...b)
      const farStart = new Vector3(...d), farEnd = new Vector3(...c)
      const point = new Vector3()
      for (let i = 0; i < count; i++) {
        const bounds = new Box3()
        for (const t of [i / count, (i + 1) / count]) {
          bounds.expandByPoint(point.lerpVectors(start, end, t))
          bounds.expandByPoint(point.lerpVectors(farStart, farEnd, t))
        }
        solid(kind, bounds.expandByScalar(0.02))
      }
    },
    planter(x: number, z: number, half: number, radius: number) {
      const add = (west: number, east: number, depth: number) => {
        solid('planter', new Box3(new Vector3(west, 0, z - depth), new Vector3(east, 0.57, z + depth)))
      }
      add(x - half, x + half, radius)
      // Match each rounded end with short stepped blocks, enclosing the rim.
      for (let i = 0; i < 6; i++) {
        const inner = radius * i / 6, outer = radius * (i + 1) / 6
        const depth = Math.sqrt(radius * radius - inner * inner)
        add(x - half - outer, x - half - inner, depth)
        add(x + half + inner, x + half + outer, depth)
      }
    },
    finish() {
      const { building, plaza, entrance } = exteriorLayout
      const [west, east] = plaza.x, [front, back] = plaza.z
      const [apronWest, apronEast] = building.x, threshold = entrance.innerZ
      const edge = (x0: number, z0: number, x1: number, z1: number) =>
        player.push({ kind: 'world-edge', min: [x0, 0, z0], max: [x1, bodyHeight, z1] })
      // The supported surface is the plaza plus the narrower paving behind its
      // north edge. The wall and vestibule pieces block access to the interior.
      edge(west - 1, front - 1, west, back + 1)
      edge(east, front - 1, east + 1, back + 1)
      edge(west, back, east, back + 1)
      edge(west, threshold, apronWest, front)
      edge(apronEast, threshold, east, front)
      if (connectedPortal) {
        edge(west, threshold - 1, entrance.x[0], threshold)
        edge(entrance.x[1], threshold - 1, east, threshold)
      } else {
        edge(west, threshold - 1, east, threshold)
      }
      camera.push(new Box3(new Vector3(west - 8, -1, threshold - 8), new Vector3(east + 8, 0, back + 8)))
      return { player, camera }
    },
  }
}

export function readExteriorBoundaries(scene: Scene) {
  return scene.getObjectByName(exteriorZoneName)?.userData.exteriorBoundaries as
    ReturnType<ReturnType<typeof createExteriorBoundaries>['finish']> | undefined
}
