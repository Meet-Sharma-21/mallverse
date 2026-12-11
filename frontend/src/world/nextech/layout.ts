// One scene unit is one metre. The entrance faces +Z and the rear wall faces -Z.
export const layout = { width: 18, depth: 20, height: 4.5, entrance: 3.8 } as const

export const viewpoints = {
  aisle: { label: 'Entrance aisle', azimuth: 0.16, elevation: 0.17, distance: 0.98 },
  reception: { label: 'Reception side', azimuth: -0.98, elevation: 0.27, distance: 0.92 },
  storefront: { label: 'Glass storefront', azimuth: 2.87, elevation: 0.20, distance: 0.96 },
} as const
export type Viewpoint = keyof typeof viewpoints
