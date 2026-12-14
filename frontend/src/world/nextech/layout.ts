// One scene unit is one metre. The entrance faces +Z and the rear wall faces -Z.
export const layout = { width: 18, depth: 20, height: 4.5, entrance: 3.8 } as const
export const storefrontApronDepth = 1.32

export const viewpoints = {
  aisle: { label: 'Entrance aisle', azimuth: 0.16, elevation: 0.17, distance: 0.98 },
  reception: { label: 'Reception side', azimuth: -0.98, elevation: 0.27, distance: 0.92 },
  storefront: { label: 'Glass storefront', azimuth: 2.87, elevation: 0.20, distance: 0.96 },
} as const
export type Viewpoint = keyof typeof viewpoints

// Positions and support dimensions shared by the architecture and merchandising.
export const islandTop = { width: layout.width * 0.21, depth: 1.8, y: 0.97 } as const
const islandX = layout.width * 0.22, islandZ = layout.depth * 0.16
export const islands = {
  mobile: { x: -islandX, z: islandZ },
  computing: { x: islandX, z: islandZ },
  audio: { x: -islandX, z: -islandZ },
  wearables: { x: islandX, z: -islandZ },
} as const

export const wallShelf = {
  x: layout.width / 2 - 0.53, width: 0.63, thickness: 0.085,
} as const
export const wallBay = { spacing: layout.depth / 3, depth: layout.depth / 3 - 0.12 } as const
