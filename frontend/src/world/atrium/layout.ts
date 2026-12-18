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

export const nexTechStorefront = { id: 'nextech', x: [-50, -30], z: [-29, -11], entrance: [-30, -20],
  faces: 'east', width: 3.8, height: 4.5 } as const satisfies Storefront

export const storefronts = [
  nexTechStorefront,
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

export type FurnitureStyle =
  | 'curved-sofa'
  | 'designer-bench'
  | 'lounge-chair'
  | 'marble-coffee-table'
  | 'marble-side-table'

export type FurniturePlacement = Readonly<{
  id: string
  style: FurnitureStyle
  level: 0 | 1 | 2 | 3
  center: readonly [number, number, number]
  yaw: number
  /** Outer bounding width along local X, depth along local Z, and overall height (metres). */
  dimensions: readonly [number, number, number]
  /** Seated cushion height in metres for benches/sofas/chairs (0 for tables). */
  seatHeight: number
  /** Padded half-extents [hx, hz] and circular fallback radius for future player collision. */
  collisionHalfExtents: readonly [number, number]
  collisionRadius: number
}>

export const atriumFurniturePlacements: readonly FurniturePlacement[] = [
  // 4 curved fountain-side sofas concentric around the central fountain (~1.6 m outside r=10.27 m medallion).
  ...([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).map(([sx, sz], i) => {
    const x = sx * 10.6
    const z = sz * 6.6
    return {
      id: `fountain-sofa-${i + 1}`,
      style: 'curved-sofa' as const,
      level: 0 as const,
      center: [x, 0, z] as const,
      yaw: Math.atan2(-x, -z),
      dimensions: [2.95, 0.94, 0.78] as const,
      seatHeight: 0.44,
      collisionHalfExtents: [1.60, 0.62] as const,
      collisionRadius: 1.66,
    }
  }),
  // 4 ground-floor designer benches: 2 flanking the E/W courtyard promenade + 2 on South concourse.
  ...([-1, 1] as const).map((sx, i) => ({
    id: `ground-bench-promenade-${i + 1}`,
    style: 'designer-bench' as const,
    level: 0 as const,
    center: [sx * 16.8, 0, 0] as const,
    yaw: sx > 0 ? -Math.PI / 2 : Math.PI / 2,
    dimensions: [2.10, 0.62, 0.45] as const,
    seatHeight: 0.45,
    collisionHalfExtents: [1.15, 0.42] as const,
    collisionRadius: 1.22,
  })),
  ...([-1, 1] as const).map((sx, i) => ({
    id: `ground-bench-south-${i + 1}`,
    style: 'designer-bench' as const,
    level: 0 as const,
    center: [sx * 15.2, 0, 20.6] as const,
    yaw: Math.PI,
    dimensions: [2.10, 0.62, 0.45] as const,
    seatHeight: 0.45,
    collisionHalfExtents: [1.15, 0.42] as const,
    collisionRadius: 1.22,
  })),
  // 2 paired North concourse lounge zones (4 armchairs + 4 marble tables), clear of doorways and columns.
  ...([-1, 1] as const).flatMap((sx, zoneIdx) => {
    const cx = sx * 9.6
    const cz = -20.2
    return [
      {
        id: `lounge-chair-${zoneIdx * 2 + 1}`,
        style: 'lounge-chair' as const,
        level: 0 as const,
        center: [cx - 1.25, 0, cz] as const,
        yaw: 0.44,
        dimensions: [0.86, 0.88, 0.80] as const,
        seatHeight: 0.43,
        collisionHalfExtents: [0.54, 0.54] as const,
        collisionRadius: 0.60,
      },
      {
        id: `lounge-chair-${zoneIdx * 2 + 2}`,
        style: 'lounge-chair' as const,
        level: 0 as const,
        center: [cx + 1.25, 0, cz] as const,
        yaw: -0.44,
        dimensions: [0.86, 0.88, 0.80] as const,
        seatHeight: 0.43,
        collisionHalfExtents: [0.54, 0.54] as const,
        collisionRadius: 0.60,
      },
      {
        id: `lounge-coffee-table-${zoneIdx + 1}`,
        style: 'marble-coffee-table' as const,
        level: 0 as const,
        center: [cx, 0, cz + 0.48] as const,
        yaw: 0,
        dimensions: [0.84, 0.84, 0.40] as const,
        seatHeight: 0,
        collisionHalfExtents: [0.50, 0.50] as const,
        collisionRadius: 0.52,
      },
      {
        id: `lounge-side-table-${zoneIdx + 1}`,
        style: 'marble-side-table' as const,
        level: 0 as const,
        center: [cx + sx * 1.98, 0, cz - 0.14] as const,
        yaw: 0,
        dimensions: [0.48, 0.48, 0.54] as const,
        seatHeight: 0,
        collisionHalfExtents: [0.34, 0.34] as const,
        collisionRadius: 0.36,
      },
    ]
  }),
  // 12 upper-floor designer benches staggered cleanly between balcony planters (1.01 m behind Z = +-17.78 balustrades).
  ...([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).map(([sx, sz], i) => ({
    id: `l1-bench-${i + 1}`,
    style: 'designer-bench' as const,
    level: 1 as const,
    center: [sx * 3.2, atriumLayout.building.levels[1], sz * 19.10] as const,
    yaw: sz > 0 ? Math.PI : 0,
    dimensions: [2.10, 0.62, 0.45] as const,
    seatHeight: 0.45,
    collisionHalfExtents: [1.15, 0.42] as const,
    collisionRadius: 1.22,
  })),
  ...([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).map(([sx, sz], i) => ({
    id: `l2-bench-${i + 1}`,
    style: 'designer-bench' as const,
    level: 2 as const,
    center: [sx * 7.4, atriumLayout.building.levels[2], sz * 19.10] as const,
    yaw: sz > 0 ? Math.PI : 0,
    dimensions: [2.10, 0.62, 0.45] as const,
    seatHeight: 0.45,
    collisionHalfExtents: [1.15, 0.42] as const,
    collisionRadius: 1.22,
  })),
  ...([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).map(([sx, sz], i) => ({
    id: `l3-bench-${i + 1}`,
    style: 'designer-bench' as const,
    level: 3 as const,
    center: [sx * 13.2, atriumLayout.building.levels[3], sz * 19.10] as const,
    yaw: sz > 0 ? Math.PI : 0,
    dimensions: [2.10, 0.62, 0.45] as const,
    seatHeight: 0.45,
    collisionHalfExtents: [1.15, 0.42] as const,
    collisionRadius: 1.22,
  })),
] as const

export const atriumGroundFurnitureFootprints = atriumFurniturePlacements.filter(f => f.level === 0)

export type DirectoryFloorCode = 'G' | 'L1' | 'L2' | 'L3'
export type DirectoryDestinationStatus = 'walk-in' | 'showroom-preview' | 'coming-soon' | 'planned'

export type DirectoryStoreRecord = Readonly<{
  id: string
  name: string
  category: string
  level: DirectoryFloorCode
  floorIndex: 0 | 1 | 2 | 3
  boundsX: readonly [number, number]
  boundsZ: readonly [number, number]
  entrance: readonly [number, number]
  faces: 'east' | 'west' | 'south'
  status: DirectoryDestinationStatus
  statusLabel: string
}>

export const atriumDirectoryStores: readonly DirectoryStoreRecord[] = [
  { id: 'nextech', name: 'NexTech', category: 'Electronics', level: 'G', floorIndex: 0, boundsX: [-50, -30], boundsZ: [-29, -11], entrance: [-30, -20], faces: 'east', status: 'showroom-preview', statusLabel: 'Showroom Tab · Portal Planned' },
  { id: 'harvest-hall', name: 'Harvest Hall', category: 'Supermarket', level: 'G', floorIndex: 0, boundsX: [30, 55], boundsZ: [-42, -11], entrance: [30, -20], faces: 'west', status: 'coming-soon', statusLabel: 'Opening Soon · Shell' },
  { id: 'aurel-atelier', name: 'Aurel Atelier', category: 'Fashion', level: 'G', floorIndex: 0, boundsX: [-55, -30], boundsZ: [11, 42], entrance: [-30, 20], faces: 'east', status: 'coming-soon', statusLabel: 'Opening Soon · Shell' },
  { id: 'vector-motor-gallery', name: 'Vector Motor Gallery', category: 'Automobiles', level: 'G', floorIndex: 0, boundsX: [30, 55], boundsZ: [11, 42], entrance: [30, 20], faces: 'west', status: 'coming-soon', statusLabel: 'Opening Soon · Shell' },
  { id: 'lumen-jewels', name: 'Lumen Jewels', category: 'Jewellery', level: 'G', floorIndex: 0, boundsX: [-18, 18], boundsZ: [-42, -27], entrance: [0, -27], faces: 'south', status: 'coming-soon', statusLabel: 'Opening Soon · Shell' },

  { id: 'meridian-time', name: 'Meridian Time', category: 'Luxury Watches', level: 'L1', floorIndex: 1, boundsX: [-55, -30], boundsZ: [-42, -11], entrance: [-30, -20], faces: 'east', status: 'planned', statusLabel: 'Planned · Upper Level' },
  { id: 'vela-jewellery', name: 'Vela Jewellery', category: 'Jewellery', level: 'L1', floorIndex: 1, boundsX: [30, 55], boundsZ: [-42, -11], entrance: [30, -20], faces: 'west', status: 'planned', statusLabel: 'Planned · Upper Level' },
  { id: 'silhouette-house', name: 'Silhouette House', category: 'Fashion', level: 'L1', floorIndex: 1, boundsX: [-55, -30], boundsZ: [11, 42], entrance: [-30, 20], faces: 'east', status: 'planned', statusLabel: 'Planned · Upper Level' },
  { id: 'stride-studio', name: 'Stride Studio', category: 'Footwear', level: 'L1', floorIndex: 1, boundsX: [30, 55], boundsZ: [11, 42], entrance: [30, 20], faces: 'west', status: 'planned', statusLabel: 'Planned · Upper Level' },
  { id: 'calibre-gallery', name: 'Calibre Gallery', category: 'Luxury Watches', level: 'L1', floorIndex: 1, boundsX: [-18, 18], boundsZ: [-42, -27], entrance: [0, -27], faces: 'south', status: 'planned', statusLabel: 'Planned · Upper Level' },

  { id: 'orbit-arcade', name: 'Orbit Arcade', category: 'Gaming', level: 'L2', floorIndex: 2, boundsX: [-55, -30], boundsZ: [-42, -11], entrance: [-30, -20], faces: 'east', status: 'planned', statusLabel: 'Planned · Upper Level' },
  { id: 'signal-lab', name: 'Signal Lab', category: 'Electronics', level: 'L2', floorIndex: 2, boundsX: [30, 55], boundsZ: [-42, -11], entrance: [30, -20], faces: 'west', status: 'planned', statusLabel: 'Planned · Upper Level' },
  { id: 'form-and-grain', name: 'Form & Grain', category: 'Furniture', level: 'L2', floorIndex: 2, boundsX: [-55, -30], boundsZ: [11, 42], entrance: [-30, 20], faces: 'east', status: 'planned', statusLabel: 'Planned · Upper Level' },
  { id: 'tread-collective', name: 'Tread Collective', category: 'Footwear', level: 'L2', floorIndex: 2, boundsX: [30, 55], boundsZ: [11, 42], entrance: [30, 20], faces: 'west', status: 'planned', statusLabel: 'Planned · Upper Level' },
  { id: 'iris-collective', name: 'Iris Collective', category: 'Fashion', level: 'L2', floorIndex: 2, boundsX: [-18, 18], boundsZ: [-42, -27], entrance: [0, -27], faces: 'south', status: 'planned', statusLabel: 'Planned · Upper Level' },

  { id: 'saffron-table', name: 'Saffron Table', category: 'Food Court', level: 'L3', floorIndex: 3, boundsX: [-55, -30], boundsZ: [-42, -11], entrance: [-30, -20], faces: 'east', status: 'planned', statusLabel: 'Planned · Upper Level' },
  { id: 'ember-kitchen', name: 'Ember Kitchen', category: 'Food Court', level: 'L3', floorIndex: 3, boundsX: [30, 55], boundsZ: [-42, -11], entrance: [30, -20], faces: 'west', status: 'planned', statusLabel: 'Planned · Upper Level' },
  { id: 'velvet-crumb', name: 'Velvet Crumb', category: 'Food Court', level: 'L3', floorIndex: 3, boundsX: [-55, -30], boundsZ: [11, 42], entrance: [-30, 20], faces: 'east', status: 'planned', statusLabel: 'Planned · Upper Level' },
  { id: 'citrus-and-steam', name: 'Citrus & Steam', category: 'Food Court', level: 'L3', floorIndex: 3, boundsX: [30, 55], boundsZ: [11, 42], entrance: [30, 20], faces: 'west', status: 'planned', statusLabel: 'Planned · Upper Level' },
  { id: 'stillroom-living', name: 'Stillroom Living', category: 'Furniture', level: 'L3', floorIndex: 3, boundsX: [-18, 18], boundsZ: [-42, -27], entrance: [0, -27], faces: 'south', status: 'planned', statusLabel: 'Planned · Upper Level' },
] as const

export type DirectoryKioskPlacement = Readonly<{
  id: string
  level: 0 | 1 | 2 | 3
  floorCode: DirectoryFloorCode
  zoneTitle: string
  center: readonly [number, number, number]
  yaw: number
  /** Outer width, plinth depth, and height (metres). */
  dimensions: readonly [number, number, number]
  collisionHalfExtents: readonly [number, number]
  collisionRadius: number
}>

export const atriumDirectoryKiosks: readonly DirectoryKioskPlacement[] = [
  { id: 'dir-g-south-west', level: 0, floorCode: 'G', zoneTitle: 'South Arrival Threshold', center: [-6.4, atriumLayout.building.levels[0], 23.6], yaw: 0.28, dimensions: [0.86, 0.42, 1.82], collisionHalfExtents: [0.54, 0.34], collisionRadius: 0.58 },
  { id: 'dir-g-north-west', level: 0, floorCode: 'G', zoneTitle: 'North-West Concourse', center: [-17.8, atriumLayout.building.levels[0], -18.8], yaw: 0.72, dimensions: [0.86, 0.42, 1.82], collisionHalfExtents: [0.54, 0.34], collisionRadius: 0.58 },
  { id: 'dir-l1-nw', level: 1, floorCode: 'L1', zoneTitle: 'Level 1 · North-West Loop', center: [-15.6, atriumLayout.building.levels[1], -19.0], yaw: 0.38, dimensions: [0.86, 0.42, 1.82], collisionHalfExtents: [0.54, 0.34], collisionRadius: 0.58 },
  { id: 'dir-l1-se', level: 1, floorCode: 'L1', zoneTitle: 'Level 1 · South-East Loop', center: [15.6, atriumLayout.building.levels[1], 19.0], yaw: -2.76, dimensions: [0.86, 0.42, 1.82], collisionHalfExtents: [0.54, 0.34], collisionRadius: 0.58 },
  { id: 'dir-l2-ne', level: 2, floorCode: 'L2', zoneTitle: 'Level 2 · North-East Loop', center: [17.6, atriumLayout.building.levels[2], -19.0], yaw: -0.45, dimensions: [0.86, 0.42, 1.82], collisionHalfExtents: [0.54, 0.34], collisionRadius: 0.58 },
  { id: 'dir-l2-sw', level: 2, floorCode: 'L2', zoneTitle: 'Level 2 · South-West Loop', center: [-17.6, atriumLayout.building.levels[2], 19.0], yaw: 2.69, dimensions: [0.86, 0.42, 1.82], collisionHalfExtents: [0.54, 0.34], collisionRadius: 0.58 },
  { id: 'dir-l3-nw', level: 3, floorCode: 'L3', zoneTitle: 'Level 3 · North-West Loop', center: [-18.0, atriumLayout.building.levels[3], -19.0], yaw: 0.42, dimensions: [0.86, 0.42, 1.82], collisionHalfExtents: [0.54, 0.34], collisionRadius: 0.58 },
  { id: 'dir-l3-se', level: 3, floorCode: 'L3', zoneTitle: 'Level 3 · South Dining Outlook', center: [3.0, atriumLayout.building.levels[3], 19.0], yaw: -2.89, dimensions: [0.86, 0.42, 1.82], collisionHalfExtents: [0.54, 0.34], collisionRadius: 0.58 },
] as const

export type AdDisplayPlacement = Readonly<{
  id: string
  campaignId: string
  storeId: string
  level: 0 | 1 | 2 | 3
  center: readonly [number, number, number]
  yaw: number
  dimensions: readonly [number, number, number]
  collisionHalfExtents: readonly [number, number]
  collisionRadius: number
}>

export const atriumAdDisplays: readonly AdDisplayPlacement[] = [
  { id: 'ad-g-arrival-east', campaignId: 'nextech', storeId: 'nextech', level: 0, center: [6.4, atriumLayout.building.levels[0], 23.6], yaw: -0.28, dimensions: [1.10, 0.32, 2.35], collisionHalfExtents: [0.64, 0.28], collisionRadius: 0.68 },
  { id: 'ad-g-north-east', campaignId: 'lumen-jewels', storeId: 'lumen-jewels', level: 0, center: [18.2, atriumLayout.building.levels[0], -18.8], yaw: -0.68, dimensions: [1.10, 0.32, 2.35], collisionHalfExtents: [0.64, 0.28], collisionRadius: 0.68 },
  { id: 'ad-g-west-north', campaignId: 'aurel-atelier', storeId: 'aurel-atelier', level: 0, center: [-18.8, atriumLayout.building.levels[0], -7.8], yaw: Math.PI / 2, dimensions: [1.10, 0.32, 2.35], collisionHalfExtents: [0.64, 0.28], collisionRadius: 0.68 },
  { id: 'ad-g-east-south', campaignId: 'vector-motor-gallery', storeId: 'vector-motor-gallery', level: 0, center: [18.8, atriumLayout.building.levels[0], 7.8], yaw: -Math.PI / 2, dimensions: [1.10, 0.32, 2.35], collisionHalfExtents: [0.64, 0.28], collisionRadius: 0.68 },
  { id: 'ad-l1-ne', campaignId: 'meridian-time', storeId: 'meridian-time', level: 1, center: [15.6, atriumLayout.building.levels[1], -19.0], yaw: -0.38, dimensions: [1.10, 0.32, 2.35], collisionHalfExtents: [0.64, 0.28], collisionRadius: 0.68 },
  { id: 'ad-l1-sw', campaignId: 'stride-studio', storeId: 'stride-studio', level: 1, center: [-15.6, atriumLayout.building.levels[1], 19.0], yaw: 2.76, dimensions: [1.10, 0.32, 2.35], collisionHalfExtents: [0.64, 0.28], collisionRadius: 0.68 },
  { id: 'ad-l2-nw', campaignId: 'harvest-hall', storeId: 'harvest-hall', level: 2, center: [-17.6, atriumLayout.building.levels[2], -19.0], yaw: 0.45, dimensions: [1.10, 0.32, 2.35], collisionHalfExtents: [0.64, 0.28], collisionRadius: 0.68 },
  { id: 'ad-l3-ne', campaignId: 'saffron-table', storeId: 'saffron-table', level: 3, center: [18.0, atriumLayout.building.levels[3], -19.0], yaw: -0.42, dimensions: [1.10, 0.32, 2.35], collisionHalfExtents: [0.64, 0.28], collisionRadius: 0.68 },
] as const

export const atriumChandelierBounds = {
  id: 'atrium-signature-chandelier',
  center: [0, 0] as const,
  outerRadius: 4.38,
  minY: 14.90,
  maxY: 27.83,
  ringRadii: [4.30, 3.25, 2.25, 1.32] as const,
  ringElevations: [21.8, 19.8, 17.8, 15.8] as const,
} as const

export const atriumFloorIdentificationSigns = [
  { id: 'floor-id-g', level: 0 as const, code: 'G', title: 'LEVEL G', subtitle: 'ARRIVAL & COURTYARD', position: [-24.2, atriumLayout.building.levels[0] + 3.69, -26.86] as const },
  { id: 'floor-id-l1', level: 1 as const, code: 'L1', title: 'LEVEL 1', subtitle: 'STYLE & HOROLOGY', position: [-24.2, atriumLayout.building.levels[1] + 3.69, -26.86] as const },
  { id: 'floor-id-l2', level: 2 as const, code: 'L2', title: 'LEVEL 2', subtitle: 'DESIGN & TECHNOLOGY', position: [-24.2, atriumLayout.building.levels[2] + 3.69, -26.86] as const },
  { id: 'floor-id-l3', level: 3 as const, code: 'L3', title: 'LEVEL 3', subtitle: 'DINING & LIVING', position: [-24.2, atriumLayout.building.levels[3] + 3.69, -26.86] as const },
] as const

export type DirectionalSignPlacement = Readonly<{
  id: string
  level: 0 | 1 | 2 | 3
  mount: 'ceiling-blade' | 'wall-header'
  center: readonly [number, number, number]
  yaw: number
  width: number
  height: number
  frontText: string
  backText?: string
}>

export const atriumDirectionalSigns: readonly DirectionalSignPlacement[] = [
  { id: 'dir-sign-g-south-w', level: 0, mount: 'ceiling-blade', center: [-16.0, 3.88, 22.0], yaw: 0, width: 3.1, height: 0.48, frontText: '← Aurel Atelier   |   ↑ West Loop   |   Fountain →', backText: '← Vector Motor   |   ↑ Arrival Exit   |   Aurel Atelier →' },
  { id: 'dir-sign-g-south-e', level: 0, mount: 'ceiling-blade', center: [16.0, 3.88, 22.0], yaw: 0, width: 3.1, height: 0.48, frontText: '← Fountain   |   ↑ East Loop   |   Vector Motor →', backText: '← Vector Motor   |   ↑ Arrival Exit   |   Fountain →' },
  { id: 'dir-sign-g-north-w', level: 0, mount: 'ceiling-blade', center: [-27.5, 3.88, -14.2], yaw: 0, width: 3.1, height: 0.48, frontText: '← NexTech (Showroom Tab)   |   ↑ North Link   |   Lumen →', backText: '↑ Aurel Atelier   |   West Core (Planned) →' },
  { id: 'dir-sign-g-north-e', level: 0, mount: 'ceiling-blade', center: [27.5, 3.88, -14.2], yaw: 0, width: 3.1, height: 0.48, frontText: '← Lumen Jewels   |   ↑ North Link   |   Harvest Hall →', backText: '← East Core (Planned)   |   ↑ Vector Motor' },
  { id: 'dir-sign-g-core-w', level: 0, mount: 'wall-header', center: [-29.90, 3.65, 0], yaw: Math.PI / 2, width: 4.2, height: 0.56, frontText: '← Aurel Atelier   ·   WEST CORE LIFTS & STAIRS (PLANNED)   ·   NexTech →' },
  { id: 'dir-sign-g-core-e', level: 0, mount: 'wall-header', center: [29.90, 3.65, 0], yaw: -Math.PI / 2, width: 4.2, height: 0.56, frontText: '← Harvest Hall   ·   EAST CORE LIFTS & STAIRS (PLANNED)   ·   Vector Motor →' },

  { id: 'dir-sign-l1-w', level: 1, mount: 'ceiling-blade', center: [-27.5, atriumLayout.building.levels[1] + 3.88, -14.2], yaw: 0, width: 3.1, height: 0.48, frontText: '← Meridian Time   |   ↑ North Link   |   Calibre Gallery →', backText: '↑ Silhouette House   |   L1 West Core (Planned) →' },
  { id: 'dir-sign-l1-e', level: 1, mount: 'ceiling-blade', center: [27.5, atriumLayout.building.levels[1] + 3.88, 14.2], yaw: 0, width: 3.1, height: 0.48, frontText: '← Central Void   |   ↑ Vela Jewellery   |   East Core (Planned) →', backText: '← Stride Studio   |   ↑ South Outlook   |   Silhouette →' },
  { id: 'dir-sign-l2-w', level: 2, mount: 'ceiling-blade', center: [-27.5, atriumLayout.building.levels[2] + 3.88, -14.2], yaw: 0, width: 3.1, height: 0.48, frontText: '← Orbit Arcade   |   ↑ North Link   |   Iris Collective →', backText: '↑ Form & Grain   |   L2 West Core (Planned) →' },
  { id: 'dir-sign-l2-e', level: 2, mount: 'ceiling-blade', center: [27.5, atriumLayout.building.levels[2] + 3.88, 14.2], yaw: 0, width: 3.1, height: 0.48, frontText: '← Central Void   |   ↑ Signal Lab   |   East Core (Planned) →', backText: '← Tread Collective   |   ↑ South Outlook   |   Form & Grain →' },
  { id: 'dir-sign-l3-w', level: 3, mount: 'ceiling-blade', center: [-27.5, atriumLayout.building.levels[3] + 3.88, -14.2], yaw: 0, width: 3.1, height: 0.48, frontText: '← Saffron Table   |   ↑ North Link   |   Stillroom Living →', backText: '↑ Velvet Crumb   |   L3 West Core (Planned) →' },
  { id: 'dir-sign-l3-e', level: 3, mount: 'ceiling-blade', center: [27.5, atriumLayout.building.levels[3] + 3.88, 14.2], yaw: 0, width: 3.1, height: 0.48, frontText: '← Central Void   |   ↑ Ember Kitchen   |   East Core (Planned) →', backText: '← Citrus & Steam   |   ↑ Dining Terrace   |   Velvet Crumb →' },
] as const

export const atriumGroundInstallationFootprints = [
  ...atriumDirectoryKiosks.filter(k => k.level === 0),
  ...atriumAdDisplays.filter(a => a.level === 0),
] as const
