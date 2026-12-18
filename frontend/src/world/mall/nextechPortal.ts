import type { PlayerBoxBoundary } from '../../player/playerCollision'
import { nexTechStorefront } from '../atrium/layout'

export const nexTechEntrance = [nexTechStorefront.entrance[0], 0, nexTechStorefront.entrance[1]] as const
export const nexTechCentre = [-40, 0, -20] as const
export const nexTechYaw = Math.PI / 2

export const nexTechGate: PlayerBoxBoundary = {
  kind: 'nextech-preparation',
  min: [-30.20, 0, -29],
  max: [-30.02, 4.5, -11],
}

export function inNexTech([x, , z]: readonly [number, number, number]) {
  return x < nexTechEntrance[0] && x > nexTechStorefront.x[0] && z > nexTechStorefront.z[0] && z < nexTechStorefront.z[1]
}
