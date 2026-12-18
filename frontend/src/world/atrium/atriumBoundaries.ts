import { Box3, Vector3 } from 'three'
import type { PlayerCollisionBoundary } from '../../player/playerCollision'
import type { CameraObstacle } from '../../player/playerCameraFollow'
import {
  atriumAdDisplays,
  atriumDirectoryKiosks,
  atriumFountainFootprint,
  atriumGroundFurnitureFootprints,
  atriumLandscapingPlacements,
  atriumLayout,
  transport,
} from './layout'

export type AtriumSolid =
  | 'wall'
  | 'column'
  | 'storefront'
  | 'escalator'
  | 'core'
  | 'fountain'
  | 'planter'
  | 'furniture'
  | 'kiosk'
  | 'ad-display'
  | 'readiness-gate'

export type AtriumBoundarySet = {
  /** Player bounds with readiness gate locked at Z = 40 (while atrium assets finish streaming). */
  lockedPlayer: readonly PlayerCollisionBoundary<AtriumSolid>[]
  /** Player bounds once Grand Atrium assets are ready. */
  readyPlayer: readonly PlayerCollisionBoundary<AtriumSolid>[]
  /** Camera obstruction geometry for Grand Atrium walls, installations, and overhangs. */
  camera: readonly CameraObstacle[]
}

function box(
  kind: AtriumSolid,
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
): PlayerCollisionBoundary<AtriumSolid> {
  return {
    shape: 'box',
    kind,
    min: [Math.min(minX, maxX), Math.min(minY, maxY), Math.min(minZ, maxZ)],
    max: [Math.max(minX, maxX), Math.max(minY, maxY), Math.max(minZ, maxZ)],
  }
}

function camBox(minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number) {
  return new Box3(
    new Vector3(Math.min(minX, maxX), Math.min(minY, maxY), Math.min(minZ, maxZ)),
    new Vector3(Math.max(minX, maxX), Math.max(minY, maxY), Math.max(minZ, maxZ)),
  )
}

export function createAtriumBoundaries(connectedNexTech = false): AtriumBoundarySet {
  const player: PlayerCollisionBoundary<AtriumSolid>[] = []
  const camera: CameraObstacle[] = []
  const clear = atriumLayout.ceilingClearance[0]
  const { arrival, concourse, innerThreshold, opening, building } = atriumLayout

  const addSolidBox = (
    kind: AtriumSolid,
    minX: number,
    minY: number,
    minZ: number,
    maxX: number,
    maxY: number,
    maxZ: number,
    includeCamera = true,
  ) => {
    player.push(box(kind, minX, minY, minZ, maxX, maxY, maxZ))
    if (includeCamera) camera.push(camBox(minX, minY, minZ, maxX, maxY, maxZ))
  }

  // 1. Arrival lobby walls, stone pilasters, and Z = 40 portal flanks + overhead header.
  for (const sign of [-1, 1] as const) {
    const wallMinX = sign < 0 ? -12.44 : 12.00
    const wallMaxX = sign < 0 ? -12.00 : 12.44
    addSolidBox('wall', wallMinX, 0, arrival.z[0], wallMaxX, clear, innerThreshold + 0.32)

    for (const z of [28.7, 31.7, 34.7, 37.7]) {
      const pMinX = sign < 0 ? -12.00 : 11.32
      const pMaxX = sign < 0 ? -11.32 : 12.00
      addSolidBox('wall', pMinX, 0, z - 0.21, pMaxX, clear, z + 0.21)
    }

    // Z = 40 wall panels flanking the X = [-4, +4] portal opening
    addSolidBox('wall', sign * 4.0, 0, innerThreshold, sign * 12.0, clear, innerThreshold + 0.32)
    // Portal bronze cheek jambs align flush against exterior vestibule cheeks at Z = 40.00
    addSolidBox('wall', sign * 4.0, 0, innerThreshold - 0.24, sign * 4.24, 3.6, innerThreshold)

    // South concourse end walls (X = +-12..+-30, Z = 27.00..27.42)
    addSolidBox('wall', sign * 12.0, 0, concourse.z[1], sign * 30.40, clear, concourse.z[1] + 0.42)
    // North concourse end walls (X = +-18..+-30, Z = -27.42..-27.00)
    addSolidBox('wall', sign * 18.0, 0, -concourse.z[1] - 0.42, sign * (connectedNexTech && sign < 0 ? 30 : 30.40), clear, -concourse.z[1])

    // Flanking core piers beside X = +-30
    addSolidBox('wall', sign * 30.0, 0, -11.0, sign * 30.40, clear, -9.0)
    addSolidBox('wall', sign * 30.0, 0, 9.0, sign * 30.40, clear, 11.0)
  }

  // Portal header lintel above X = [-4, 4], Y = 3.6..5.4 at Z = 40
  camera.push(camBox(-4.24, 3.6, innerThreshold - 0.145, 4.24, clear, innerThreshold + 0.32))
  // Arrival ceiling soffit camera cap and atrium floor camera cap
  camera.push(camBox(arrival.x[0], clear, arrival.z[0], arrival.x[1], building.levels[1], innerThreshold))
  camera.push(camBox(-concourse.x[1] - 8, -1, -concourse.z[1] - 8, concourse.x[1] + 8, 0, innerThreshold + 1))

  // 2. Ground-floor storefronts (preserving full 5 m bypasses inside X = [-30, 30])
  if (!connectedNexTech) addSolidBox('storefront', -31.5, 0, -29.0, -30.0, clear, -11.0)
  addSolidBox('storefront', -31.5, 0, 11.0, -30.0, clear, concourse.z[1] + 0.42)
  addSolidBox('storefront', 30.0, 0, -concourse.z[1] - 0.42, 31.5, clear, -11.0)
  addSolidBox('storefront', 30.0, 0, 11.0, 31.5, clear, concourse.z[1] + 0.42)
  addSolidBox('storefront', -18.0, 0, -29.0, 18.0, clear, -concourse.z[1])

  // 3. Transport cores (sealed lift/stair walls at |X| = 34.88, core side walls at Z = +-9)
  for (const sign of [-1, 1] as const) {
    addSolidBox('core', sign * 34.88, 0, -9.2, sign * 36.2, clear, 9.2)
    addSolidBox('core', sign * 30.0, 0, -9.18, sign * 35.2, clear, -8.82)
    addSolidBox('core', sign * 30.0, 0, 8.82, sign * 35.2, clear, 9.18)
  }

  // 4. Reserved escalator zones (walkway blocker only; open air above)
  for (const esc of transport.escalators) {
    addSolidBox('escalator', esc.x[0], 0, esc.z[0], esc.x[1], 2.2, esc.z[1], false)
  }

  // 5. Four structural mega-columns at [+-21.2, +-15.0]
  for (const sx of [-1, 1] as const) {
    for (const sz of [-1, 1] as const) {
      const cx = sx * 21.2
      const cz = sz * 15.0
      player.push({
        shape: 'circle',
        kind: 'column',
        center: [cx, 0, cz],
        radius: 0.78,
        minY: 0,
        maxY: building.roof,
      })
      camera.push(camBox(cx - 0.78, 0, cz - 0.78, cx + 0.78, building.roof, cz + 0.78))
    }
  }

  // Upper-floor concourse soffit slab caps keep third-person camera below Level 1 deck under overhangs
  const l1 = building.levels[1]
  camera.push(camBox(-concourse.x[1], clear, -opening.z[1], -opening.x[1], l1, opening.z[1]))
  camera.push(camBox(opening.x[1], clear, -opening.z[1], concourse.x[1], l1, opening.z[1]))
  camera.push(camBox(-concourse.x[1], clear, -concourse.z[1], concourse.x[1], l1, -opening.z[1]))
  camera.push(camBox(-concourse.x[1], clear, opening.z[1], concourse.x[1], l1, concourse.z[1]))

  // 6. Central luxury fountain (reserved 4.25 m collision radius)
  player.push({
    shape: 'circle',
    kind: 'fountain',
    center: [atriumFountainFootprint.center[0], 0, atriumFountainFootprint.center[1]],
    radius: atriumFountainFootprint.collisionRadius,
    minY: 0,
    maxY: atriumFountainFootprint.height,
  })
  camera.push(camBox(-4.08, 0, -4.08, 4.08, 0.72, 4.08))
  camera.push(camBox(-1.35, 0.7, -1.35, 1.35, atriumFountainFootprint.height, 1.35))

  // 7. Ground-floor landscaping planters (level === 0)
  for (const p of atriumLandscapingPlacements) {
    if (p.level !== 0) continue
    if (p.style === 'courtyard-octagon' || p.style === 'arrival-cylinder') {
      player.push({
        shape: 'circle',
        kind: 'planter',
        center: p.center,
        radius: p.collisionRadius,
        minY: 0,
        maxY: p.rimHeight + (p.style === 'courtyard-octagon' ? 2.6 : 1.8),
      })
    } else {
      player.push({
        shape: 'obb',
        kind: 'planter',
        center: p.center,
        halfExtents: [p.footprint[0] * 0.5 + 0.04, p.footprint[1] * 0.5 + 0.04],
        yaw: p.yaw,
        minY: 0,
        maxY: p.rimHeight + 0.7,
      })
    }
    camera.push({
      kind: 'obb',
      center: [p.center[0], p.rimHeight * 0.5, p.center[2]],
      halfExtents: [p.footprint[0] * 0.5, p.rimHeight * 0.5, p.footprint[1] * 0.5],
      yaw: p.yaw,
    })
  }

  // 8. Ground-floor luxury furniture (committed yaw & collisionHalfExtents without double-padding)
  for (const f of atriumGroundFurnitureFootprints) {
    player.push({
      shape: 'obb',
      kind: 'furniture',
      center: f.center,
      halfExtents: f.collisionHalfExtents,
      yaw: f.yaw,
      minY: 0,
      maxY: f.dimensions[2],
    })
    camera.push({
      kind: 'obb',
      center: [f.center[0], f.dimensions[2] * 0.5, f.center[2]],
      halfExtents: [f.dimensions[0] * 0.5, f.dimensions[2] * 0.5, f.dimensions[1] * 0.5],
      yaw: f.yaw,
    })
  }

  // 9. Ground-floor directory kiosks
  for (const k of atriumDirectoryKiosks) {
    if (k.level !== 0) continue
    player.push({
      shape: 'obb',
      kind: 'kiosk',
      center: k.center,
      halfExtents: k.collisionHalfExtents,
      yaw: k.yaw,
      minY: 0,
      maxY: k.dimensions[2],
    })
    camera.push({
      kind: 'obb',
      center: [k.center[0], k.dimensions[2] * 0.5, k.center[2]],
      halfExtents: [k.dimensions[0] * 0.5, k.dimensions[2] * 0.5, k.dimensions[1] * 0.5],
      yaw: k.yaw,
    })
  }

  // 10. Ground-floor digital advertising totems
  for (const ad of atriumAdDisplays) {
    if (ad.level !== 0) continue
    player.push({
      shape: 'obb',
      kind: 'ad-display',
      center: ad.center,
      halfExtents: ad.collisionHalfExtents,
      yaw: ad.yaw,
      minY: 0,
      maxY: ad.dimensions[2],
    })
    camera.push({
      kind: 'obb',
      center: [ad.center[0], ad.dimensions[2] * 0.5, ad.center[2]],
      halfExtents: [ad.dimensions[0] * 0.5, ad.dimensions[2] * 0.5, ad.dimensions[1] * 0.5],
      yaw: ad.yaw,
    })
  }

  const gate = box('readiness-gate', -4.2, 0, innerThreshold - 0.25, 4.2, 3.6, innerThreshold + 0.30)

  return {
    lockedPlayer: [...player, gate],
    readyPlayer: player,
    camera,
  }
}
