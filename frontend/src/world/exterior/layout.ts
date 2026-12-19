import type { PlayerTransform } from '../../player/playerCamera'

type Range = readonly [min: number, max: number]
export type PlanBounds = Readonly<{ x: Range; z: Range }>
export type PlanPoint = readonly [x: number, z: number]

type ExteriorLayout = Readonly<{
  building: PlanBounds & { readonly levels: readonly number[]; roof: number; parapet: number }
  southBay: { readonly x: Range; wingRecess: number }
  skylight: PlanBounds & { eave: number; crest: number }
  plaza: PlanBounds
  approach: PlanBounds
  entrance: { readonly x: Range; outerZ: number; innerZ: number; height: number; dividerWidth: number; railOffset: number }
  canopy: PlanBounds & { underside: number; readonly supports: readonly PlanPoint[] }
  landscaping: readonly PlanBounds[]
  spawn: PlayerTransform
}>

// Metres in mall world space. +X east, +Y up and +Z south.
// Spatial targets from docs/mall-masterplan.md.
export const exteriorLayout = {
  building: { x: [-60, 60], z: [-45, 45], levels: [0, 6.5, 12.5, 18.5], roof: 24.5, parapet: 25.5 },
  southBay: { x: [-8, 8], wingRecess: 2 },
  skylight: { x: [-20, 20], z: [-17, 17], eave: 25, crest: 28 },
  plaza: { x: [-64, 64], z: [45, 77] },
  approach: { x: [-6, 6], z: [45, 77] },
  entrance: { x: [-4, 4], outerZ: 45, innerZ: 40, height: 3.6, dividerWidth: 0.8, railOffset: 0.12 },
  canopy: { x: [-18, 18], z: [45, 55], underside: 5, supports: [[-12.5, 53], [12.5, 53]] },
  landscaping: [{ x: [-55, -14], z: [49, 70] }, { x: [14, 55], z: [49, 70] }],
  spawn: { position: [0, 0, 65], yaw: Math.PI },
} as const satisfies ExteriorLayout

/** Rounded corners turn the curtain wall onto the flanks. The portal keeps its exact jambs. */
export function exteriorOutline(): PlanPoint[] {
  const { building, southBay, entrance } = exteriorLayout
  const [west, east] = building.x
  const [north, south] = building.z
  const shoulder = south - southBay.wingRecess
  const radius = 5
  const wingEnd = east - radius
  const points: PlanPoint[] = []
  function arc(cx: number, cz: number, start: number) {
    for (let i = 1; i <= 8; i++) {
      const angle = start - Math.PI / 2 * i / 8
      points.push([cx + radius * Math.cos(angle), cz + radius * Math.sin(angle)])
    }
  }
  function line(x: number, z: number) {
    const [px, pz] = points[points.length - 1]
    const count = Math.ceil(Math.hypot(x - px, z - pz) / 3)
    for (let i = 1; i <= count; i++) points.push([px + (x - px) * i / count, pz + (z - pz) * i / count])
  }
  for (const sign of [-1, 1]) {
    if (sign > 0) points.push([entrance.x[0], south], [entrance.x[1], south])
    for (let i = 0; i <= 18; i++) {
      const t = sign < 0 ? 1 - i / 18 : i / 18
      points.push([sign * (southBay.x[1] + (wingEnd - southBay.x[1]) * t),
        south - southBay.wingRecess * t * t * (3 - 2 * t)])
    }
  }
  arc(wingEnd, shoulder - radius, Math.PI / 2)
  line(east, north + radius)
  arc(wingEnd, north + radius, 0)
  line(west + radius, north)
  arc(west + radius, north + radius, -Math.PI / 2)
  line(west, shoulder - radius)
  arc(west + radius, shoulder - radius, Math.PI)
  points.pop() // the final arc closes on the first wing point
  return points
}
