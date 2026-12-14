import { Box3, type BufferGeometry, type Matrix4 } from 'three'
import {
  defaultPlayerCollisionDimensions, type PlayerCollisionBoundary, type PlayerCollisionDimensions,
} from '../../player/playerCollision'
import { layout, storefrontApronDepth } from './layout'

export type PlayerSolidKind = 'wall' | 'glass' | 'pillar' | 'counter' | 'reception' | 'shelving'

export type PlayerSolidPart = Readonly<{
  kind: PlayerSolidKind
  geometry: BufferGeometry
  matrix: Matrix4
}>

export type NexTechPlayerBoundary = PlayerCollisionBoundary<PlayerSolidKind | 'world-edge'>

export function buildNexTechPlayerBoundaries(parts: readonly PlayerSolidPart[],
  dimensions: PlayerCollisionDimensions = defaultPlayerCollisionDimensions,
): readonly NexTechPlayerBoundary[] {
  const boundaries: NexTechPlayerBoundary[] = []
  const bounds = new Box3()
  for (const { kind, geometry, matrix } of parts) {
    if (!geometry.boundingBox) geometry.computeBoundingBox()
    if (!geometry.boundingBox) continue
    bounds.copy(geometry.boundingBox).applyMatrix4(matrix)
    if (bounds.isEmpty() || bounds.max.y <= 0 || bounds.min.y >= dimensions.height) continue
    boundaries.push({ kind, min: bounds.min.toArray(), max: bounds.max.toArray() })
  }

  // The entrance remains open at the storefront. Contain the player at the
  // outside edges of its floor apron while the exterior world is undefined.
  const side = layout.width / 2
  const front = layout.depth / 2
  const edge = front + storefrontApronDepth
  const thickness = 0.20
  const top = layout.height
  boundaries.push(
    { kind: 'world-edge', min: [-side - thickness, 0, front], max: [-side, top, edge] },
    { kind: 'world-edge', min: [side, 0, front], max: [side + thickness, top, edge] },
    { kind: 'world-edge', min: [-side - thickness, 0, edge], max: [side + thickness, top, edge + thickness] },
  )
  return boundaries
}
