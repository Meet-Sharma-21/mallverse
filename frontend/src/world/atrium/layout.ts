import { exteriorLayout } from '../exterior/layout'

type Range = readonly [number, number]
type Footprint = Readonly<{ x: Range; z: Range }>
type Storefront = Footprint & Readonly<{
  id: string
  entrance: readonly [x: number, z: number]
  faces: 'east' | 'west' | 'south'
  width: number
  height: number
}>

// World metres from the MallVerse masterplan. Share the envelope datum and
// lantern dimensions with the exterior without importing its scene or assets.
export const atriumLayout = {
  building: exteriorLayout.building,
  skylight: exteriorLayout.skylight,
  innerThreshold: exteriorLayout.entrance.innerZ,
  opening: { x: [-20, 20], z: [-17, 17] },
  concourse: { x: [-30, 30], z: [-27, 27] },
  arrival: { x: [-12, 12], z: [27, exteriorLayout.entrance.innerZ] },
  ceilingClearance: [5.4, 4.8, 4.8, 4.8],
} as const

export const storefronts = [
  { id: 'nextech', x: [-50, -30], z: [-29, -11], entrance: [-30, -20], faces: 'east', width: 3.8, height: 4.5 },
  { id: 'harvest-hall', x: [30, 55], z: [-42, -11], entrance: [30, -20], faces: 'west', width: 4, height: 5.4 },
  { id: 'aurel-atelier', x: [-55, -30], z: [11, 42], entrance: [-30, 20], faces: 'east', width: 4, height: 5.4 },
  { id: 'vector-motor-gallery', x: [30, 55], z: [11, 42], entrance: [30, 20], faces: 'west', width: 6, height: 5.4 },
  { id: 'lumen-jewels', x: [-18, 18], z: [-42, -27], entrance: [0, -27], faces: 'south', width: 4, height: 5.4 },
] as const satisfies readonly Storefront[]

export const transport = {
  cores: [{ x: [-47, -30], z: [-9, 9] }, { x: [30, 47], z: [-9, 9] }],
  lifts: [{ x: [-45, -39], z: [-7, -2] }, { x: [39, 45], z: [-7, -2] }],
  stairs: [{ x: [-45, -35], z: [1, 7] }, { x: [35, 45], z: [1, 7] }],
  escalators: [{ x: [-25, -21], z: [-12, 12] }, { x: [21, 25], z: [-12, 12] }],
} as const satisfies Record<string, readonly Footprint[]>

// Reserved central fountain collision footprint for future player navigation integration.
export const atriumFountainFootprint = {
  center: [0, 0] as const,
  outerRadius: 4.10,
  collisionRadius: 4.25,
  height: 3.10,
} as const

export type PlanterStyle =
  | 'courtyard-octagon'
  | 'arrival-cylinder'
  | 'perimeter-trough'
  | 'gallery-trough'
  | 'balcony-square'

export type PlanterPlacement = Readonly<{
  id: string
  style: PlanterStyle
  level: 0 | 1 | 2 | 3
  center: readonly [number, number, number]
  yaw: number
  /** Outer vessel width along local X and depth along local Z (metres). */
  footprint: readonly [number, number]
  /** Vessel rim height above the slab (metres) and maximum botanical canopy radius (metres). */
  rimHeight: number
  canopyRadius: number
  /** Padded collision box half-extents or circular radius for future player navigation. */
  collisionRadius: number
}>

export const atriumLandscapingPlacements: readonly PlanterPlacement[] = [
  // 4 primary courtyard Pachira ornamental trees under direct skylight void (9.3 m outside medallion).
  ...([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).map(([sx, sz], i) => ({
    id: `courtyard-tree-${i + 1}`,
    style: 'courtyard-octagon' as const,
    level: 0 as const,
    center: [sx * 15.0, 0, sz * 12.6] as const,
    yaw: ((i * 1.15) + 0.35) % (Math.PI * 2),
    footprint: [2.08, 2.08] as const,
    rimHeight: 0.82,
    canopyRadius: 1.32,
    collisionRadius: 1.48,
  })),
  // 2 arrival-threshold specimen trees framing the south concourse entry vista.
  ...([-1, 1] as const).map((sx, i) => ({
    id: `arrival-specimen-${i + 1}`,
    style: 'arrival-cylinder' as const,
    level: 0 as const,
    center: [sx * 9.0, 0, 21.0] as const,
    yaw: sx > 0 ? 0.45 : -0.45,
    footprint: [1.38, 1.38] as const,
    rimHeight: 0.74,
    canopyRadius: 0.46,
    collisionRadius: 0.80,
  })),
  // 4 restrained fountain-perimeter low planters outside the r = 10.27 m medallion ring.
  ...([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).map(([sx, sz], i) => ({
    id: `fountain-perimeter-${i + 1}`,
    style: 'perimeter-trough' as const,
    level: 0 as const,
    center: [sx * 11.2, 0, sz * 3.2] as const,
    yaw: Math.atan2(sx * 11.2, sz * 3.2),
    footprint: [1.90, 0.88] as const,
    rimHeight: 0.44,
    canopyRadius: 0.56,
    collisionRadius: 1.05,
  })),
  // 4 ground concourse pier-edge planters aligned with columns, keeping 5 m bypasses unobstructed.
  ...([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).map(([sx, sz], i) => ({
    id: `concourse-pier-${i + 1}`,
    style: 'gallery-trough' as const,
    level: 0 as const,
    center: [sx * 21.2, 0, sz * 18.2] as const,
    yaw: Math.PI / 2,
    footprint: [2.16, 0.86] as const,
    rimHeight: 0.50,
    canopyRadius: 0.54,
    collisionRadius: 1.16,
  })),
  // 12 upper-floor decorative balcony planters along north/south decks, well clear of Z = +-17.78 balustrades.
  ...([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).map(([sx, sz], i) => ({
    id: `l1-balcony-${i + 1}`,
    style: 'gallery-trough' as const,
    level: 1 as const,
    center: [sx * 8.8, atriumLayout.building.levels[1], sz * 18.85] as const,
    yaw: 0,
    footprint: [2.16, 0.86] as const,
    rimHeight: 0.50,
    canopyRadius: 0.48,
    collisionRadius: 1.16,
  })),
  ...([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).map(([sx, sz], i) => ({
    id: `l2-balcony-${i + 1}`,
    style: 'balcony-square' as const,
    level: 2 as const,
    center: [sx * 13.4, atriumLayout.building.levels[2], sz * 18.85] as const,
    yaw: 0,
    footprint: [1.12, 1.12] as const,
    rimHeight: 0.54,
    canopyRadius: 0.44,
    collisionRadius: 0.68,
  })),
  ...([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).map(([sx, sz], i) => ({
    id: `l3-balcony-${i + 1}`,
    style: 'perimeter-trough' as const,
    level: 3 as const,
    center: [sx * 7.4, atriumLayout.building.levels[3], sz * 18.85] as const,
    yaw: 0,
    footprint: [1.90, 0.88] as const,
    rimHeight: 0.44,
    canopyRadius: 0.46,
    collisionRadius: 1.04,
  })),
] as const

export const atriumGroundObstacleFootprints = atriumLandscapingPlacements.filter(p => p.level === 0)
