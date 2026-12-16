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
