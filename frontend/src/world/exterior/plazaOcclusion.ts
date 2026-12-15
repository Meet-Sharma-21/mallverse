import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RedFormat } from 'three'
import type { PlayerCollisionBoundary } from '../../player/playerCollision'
import { exteriorLayout } from './layout'

const { plaza, entrance, canopy } = exteriorLayout
export const pavingMapBounds = {
  x: plaza.x[0], z: entrance.innerZ,
  width: plaza.x[1] - plaza.x[0], depth: plaza.z[1] - entrance.innerZ,
}

// One texel per 12.5 cm. Bake the visibility of diffuse sky light on the plaza
// once from the existing footprints. Overlapping shapes take the darkest value.
export function createPavingOcclusion(footprints: readonly PlayerCollisionBoundary[]) {
  const density = 8
  const { x, z, width, depth } = pavingMapBounds
  const cols = width * density, rows = depth * density
  const data = new Uint8Array(cols * rows).fill(255)
  function shade(x0: number, z0: number, x1: number, z1: number, reach: number, strength: number) {
    const left = Math.max(0, Math.floor((x0 - reach - x) * density))
    const right = Math.min(cols, Math.ceil((x1 + reach - x) * density))
    const bottom = Math.max(0, Math.floor((z0 - reach - z) * density))
    const top = Math.min(rows, Math.ceil((z1 + reach - z) * density))
    for (let j = bottom; j < top; j++) {
      const wz = z + (j + 0.5) / density
      const dz = Math.max(0, z0 - wz, wz - z1)
      for (let i = left; i < right; i++) {
        const wx = x + (i + 0.5) / density
        const distance = Math.hypot(Math.max(0, x0 - wx, wx - x1), dz)
        const weight = Math.max(0, 1 - distance / reach)
        const index = j * cols + i
        data[index] = Math.min(data[index], Math.round(255 * (1 - strength * weight * weight)))
      }
    }
  }
  shade(canopy.x[0] + 3, canopy.z[0], canopy.x[1] - 3, canopy.z[1] - 2, 4, 0.33)
  for (const { kind, min, max } of footprints) {
    if (kind === 'world-edge' || min[1] > 0.06) continue
    shade(min[0], min[2], max[0], max[2], kind === 'facade' ? 1.5 : 0.65, 0.58)
  }
  const texture = new DataTexture(data, cols, rows, RedFormat)
  texture.name = 'Plaza diffuse sky occlusion'
  texture.generateMipmaps = true
  texture.minFilter = LinearMipmapLinearFilter
  texture.magFilter = LinearFilter
  texture.needsUpdate = true
  return texture
}
