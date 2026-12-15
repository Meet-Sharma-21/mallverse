import { exteriorLayout, type PlanBounds } from './layout'

const { plaza, building } = exteriorLayout

// All road dimensions are in metres. The plaza's existing edge remains the
// boundary of the playable scene. These coordinates describe scenery only.
export const streets = {
  mallEdge: plaza.x[1],
  mallFront: plaza.z[1],
  sidewalk: 3.2,
  roadLevel: -0.17,
  lane: 3.5,
  streetEnd: 210,
  returnStart: building.z[0] - 10,
  frontLanes: plaza.z[1] + 9,
  returnInner: plaza.x[1] + 6,
  stop: { x: [[-47, -13], [13, 47]], depth: 3.5 },
  parking: { x: [[-50, -13], [13, 50]], north: 105, bay: 2.65, depth: 5.2, aisle: 6.5 },
} as const

export const backgroundBuildings = [
  { x: -126, z: 52, width: 23, depth: 21, floors: 5, style: 0 },
  { x: -128, z: 15, width: 27, depth: 24, floors: 8, style: 1 },
  { x: -109, z: -24, width: 22, depth: 27, floors: 6, style: 2 },
  { x: -134, z: -62, width: 28, depth: 25, floors: 10, style: 1 },
  { x: -95, z: -98, width: 31, depth: 22, floors: 7, style: 0 },
  { x: -54, z: -108, width: 23, depth: 29, floors: 11, style: 1 },
  { x: -13, z: -94, width: 35, depth: 22, floors: 7, style: 2 },
  { x: 31, z: -110, width: 29, depth: 27, floors: 13, style: 0 },
  { x: 69, z: -93, width: 24, depth: 21, floors: 8, style: 1 },
  { x: 113, z: -106, width: 40, depth: 26, floors: 10, style: 2 },
  { x: 113, z: -54, width: 29, depth: 24, floors: 8, style: 0 },
  { x: 131, z: -17, width: 30, depth: 22, floors: 6, style: 1 },
  { x: 115, z: 21, width: 27, depth: 23, floors: 6, style: 2 },
  { x: 121, z: 58, width: 33, depth: 26, floors: 4, style: 0 },
  { x: -125, z: 148, width: 37, depth: 28, floors: 4, style: 2 },
  { x: 128, z: 159, width: 34, depth: 25, floors: 4, style: 1 },
  { x: -69, z: -157, width: 38, depth: 28, floors: 16, style: 2 },
  { x: 9, z: -175, width: 31, depth: 33, floors: 15, style: 1 },
  { x: 78, z: -163, width: 41, depth: 30, floors: 13, style: 0 },
] as const

export function streetGuide() {
  const { frontLanes, lane, returnInner, returnStart, streetEnd, mallFront, sidewalk } = streets
  const farCurb = frontLanes + 2 * lane
  const roads: PlanBounds[] = [
    { x: [-streetEnd, streetEnd], z: [frontLanes, farCurb] },
    { x: [-returnInner, returnInner], z: [returnStart - 2 * lane, returnStart] },
    { x: [-returnInner - 2 * lane, -returnInner], z: [returnStart - 2 * lane, frontLanes] },
    { x: [returnInner, returnInner + 2 * lane], z: [returnStart - 2 * lane, frontLanes] },
  ]
  return { roads, farCurb, dropOffCurb: mallFront + sidewalk }
}
