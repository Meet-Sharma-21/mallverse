import {
  CubeTexture, DataTexture, LinearFilter, LinearMipmapLinearFilter, RGBAFormat, SRGBColorSpace,
} from 'three'
import {
  atriumFountainFootprint, atriumFurniturePlacements, atriumGroundInstallationFootprints,
  atriumLandscapingPlacements, atriumLayout, storefronts, transport,
} from './layout'

const { building, opening, arrival } = atriumLayout

// Subtle zenith-to-horizon daylight sky visible through the elliptical skylight
// and captured in upper reflections, avoiding a flat uniform background colour.
export function createAtriumSky() {
  const size = 64
  const faces = Array.from({ length: 6 }, (_, face) => {
    const image = new ImageData(size, size)
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const u = (2 * (x + 0.5)) / size - 1
        const v = (2 * (y + 0.5)) / size - 1
        let dx = u, dy = -v, dz = 1
        if (face === 0) { dx = 1; dy = -v; dz = -u }
        else if (face === 1) { dx = -1; dy = -v; dz = u }
        else if (face === 2) { dx = u; dy = 1; dz = v }
        else if (face === 3) { dx = u; dy = -1; dz = -v }
        else if (face === 4) { dx = u; dy = -v; dz = 1 }
        else { dx = -u; dy = -v; dz = -1 }

        const len = Math.hypot(dx, dy, dz)
        const ny = dy / len
        // Subtle sun glow aligned with (-11, 23, 9) direction
        const sunDot = Math.max(0, (dx * -0.40 + dy * 0.85 + dz * 0.33) / len)
        const sunHalo = Math.pow(sunDot, 10) * 0.14

        let r: number, g: number, b: number
        if (ny >= 0) {
          const zenith = Math.pow(ny, 0.62)
          r = 242 - zenith * 58 + sunHalo * 255
          g = 236 - zenith * 22 + sunHalo * 235
          b = 224 + zenith * 18 + sunHalo * 195
        } else {
          const nadir = Math.min(1, -ny * 2.5)
          r = 242 - nadir * 58
          g = 236 - nadir * 62
          b = 224 - nadir * 60
        }
        const index = (y * size + x) * 4
        image.data.set([
          Math.min(255, Math.max(0, Math.round(r))),
          Math.min(255, Math.max(0, Math.round(g))),
          Math.min(255, Math.max(0, Math.round(b))),
          255,
        ], index)
      }
    }
    return image
  })
  const sky = new CubeTexture(faces)
  sky.name = 'Atrium skylight daylight'
  sky.colorSpace = SRGBColorSpace
  sky.minFilter = LinearFilter
  sky.generateMipmaps = false
  sky.needsUpdate = true
  return sky
}

// Bake ground-floor skylight visibility (R), architectural contact occlusion (G),
// and storefront/arrival warm spill (B) into one 512x512 RGBA DataTexture (1 MiB).
const size = 512
export function bakeAtriumPlanLighting() {
  const data = new Uint8Array(size * size * 4)
  const minX = building.x[0], maxX = building.x[1]
  const minZ = building.z[0], maxZ = building.z[1]
  const spanX = maxX - minX, spanZ = maxZ - minZ

  const columns = [
    [-21.2, -15], [21.2, -15], [-21.2, 15], [21.2, 15],
  ] as const

  const boxDistance = (px: number, pz: number, x0: number, x1: number, z0: number, z1: number) => {
    const dx = Math.max(0, x0 - px, px - x1)
    const dz = Math.max(0, z0 - pz, pz - z1)
    return Math.hypot(dx, dz)
  }

  for (let j = 0; j < size; j++) {
    const z = minZ + ((j + 0.5) / size) * spanZ
    for (let i = 0; i < size; i++) {
      const x = minX + ((i + 0.5) / size) * spanX

      // 1. Open atrium skylight visibility vs covered perimeter concourses & arrival lobby
      const openDist = boxDistance(x, z, opening.x[0], opening.x[1], opening.z[0], opening.z[1])
      const skyVis = 0.28 + 0.72 * Math.exp(-(openDist * openDist) / 28.0)

      // 2. Contact ambient occlusion under central fountain, columns, perimeter walls, core walls, and arrival pilasters
      let ao = 1.0
      const dFountain = Math.max(0, Math.hypot(x - atriumFountainFootprint.center[0], z - atriumFountainFootprint.center[1]) - atriumFountainFootprint.outerRadius)
      ao = Math.min(ao, 1 - (0.52 * Math.exp(-dFountain / 0.34) + 0.22 * Math.exp(-dFountain / 1.10)))

      for (const [cx, cz] of columns) {
        const d = Math.max(0, Math.hypot(x - cx, z - cz) - 0.72)
        const shade = 0.56 * Math.exp(-d / 0.36) + 0.26 * Math.exp(-d / 1.15)
        ao = Math.min(ao, 1 - shade)
      }

      // Concourse outer wall & storefront plinth line (X = +-30, Z = +-27)
      for (const side of [-1, 1]) {
        if (Math.abs(z) > 10 || Math.abs(x) > 30) {
          const dxWall = Math.abs(Math.abs(x) - 30)
          ao = Math.min(ao, 1 - 0.44 * Math.exp(-dxWall / 0.55))
        }
        if (z * side > 0 && !(side === 1 && Math.abs(x) < 12)) {
          const dzWall = Math.abs(z - side * 27)
          ao = Math.min(ao, 1 - 0.44 * Math.exp(-dzWall / 0.55))
        }
      }

      // Core landing walls and closed lift/stair returns
      for (const [index, core] of transport.cores.entries()) {
        const sign = index === 0 ? -1 : 1
        const stair = transport.stairs[index]
        const landingEnd = stair.x[index === 0 ? 1 : 0]
        const dCoreSide = Math.min(
          boxDistance(x, z, Math.min(sign * 30, sign * 47), Math.max(sign * 30, sign * 47), core.z[0] - 0.18, core.z[0] + 0.18),
          boxDistance(x, z, Math.min(sign * 30, sign * 47), Math.max(sign * 30, sign * 47), core.z[1] - 0.18, core.z[1] + 0.18),
          boxDistance(x, z, landingEnd - 0.18, landingEnd + 0.18, core.z[0], core.z[1]),
        )
        ao = Math.min(ao, 1 - 0.48 * Math.exp(-dCoreSide / 0.55))
      }

      // Arrival lobby walls and pilasters
      if (z > 27) {
        const dArrWall = Math.min(Math.abs(Math.abs(x) - arrival.x[1]), Math.abs(z - arrival.z[1]))
        ao = Math.min(ao, 1 - 0.48 * Math.exp(-dArrWall / 0.60))
        for (const pz of [28.7, 31.7, 34.7, 37.7]) {
          for (const side of [-1, 1]) {
            const dPilaster = boxDistance(x, z, side * 11.68 - 0.35, side * 11.68 + 0.35, pz - 0.24, pz + 0.24)
            ao = Math.min(ao, 1 - 0.50 * Math.exp(-dPilaster / 0.45))
          }
        }
      }

      // Ground-floor architectural planters & ornamental tree canopy contact occlusion
      for (const planter of atriumLandscapingPlacements) {
        if (planter.level !== 0) continue
        const dx = x - planter.center[0]
        const dz = z - planter.center[2]
        let dist: number
        if (planter.style === 'arrival-cylinder') {
          dist = Math.max(0, Math.hypot(dx, dz) - planter.footprint[0] * 0.48)
        } else {
          const c = Math.cos(-planter.yaw)
          const s = Math.sin(-planter.yaw)
          const lx = dx * c - dz * s
          const lz = dx * s + dz * c
          const hx = planter.footprint[0] * 0.48
          const hz = planter.footprint[1] * 0.48
          dist = Math.hypot(Math.max(0, Math.abs(lx) - hx), Math.max(0, Math.abs(lz) - hz))
        }
        const canopySoft = planter.style === 'courtyard-octagon' ? 0.16 * Math.exp(-dist / 1.35) : 0.08 * Math.exp(-dist / 0.85)
        ao = Math.min(ao, 1 - (0.50 * Math.exp(-dist / 0.28) + canopySoft))
      }

      // Ground-floor luxury furniture under-base soft ambient shadow & leg contact shading
      for (const item of atriumFurniturePlacements) {
        if (item.level !== 0) continue
        const dx = x - item.center[0]
        const dz = z - item.center[2]
        let dist: number
        if (item.style === 'marble-coffee-table' || item.style === 'marble-side-table') {
          const baseR = item.style === 'marble-coffee-table' ? 0.28 : 0.19
          dist = Math.max(0, Math.hypot(dx, dz) - baseR)
        } else {
          const c = Math.cos(-item.yaw)
          const s = Math.sin(-item.yaw)
          const lx = dx * c - dz * s
          const lz = dx * s + dz * c
          const hx = item.dimensions[0] * 0.42
          const hz = item.dimensions[1] * 0.40
          dist = Math.hypot(Math.max(0, Math.abs(lx) - hx), Math.max(0, Math.abs(lz) - hz))
        }
        const strength = item.style === 'curved-sofa' ? 0.34 : item.style === 'marble-side-table' ? 0.36 : 0.30
        const decay = item.style === 'curved-sofa' ? 0.45 : 0.35
        ao = Math.min(ao, 1 - strength * Math.exp(-dist / decay))
      }

      // Ground-floor digital directory kiosks & advertising totems base contact occlusion
      for (const inst of atriumGroundInstallationFootprints) {
        const dx = x - inst.center[0]
        const dz = z - inst.center[2]
        const c = Math.cos(-inst.yaw)
        const s = Math.sin(-inst.yaw)
        const lx = dx * c - dz * s
        const lz = dx * s + dz * c
        const hx = inst.dimensions[0] * 0.48
        const hz = inst.dimensions[1] * 0.48
        const dist = Math.hypot(Math.max(0, Math.abs(lx) - hx), Math.max(0, Math.abs(lz) - hz))
        ao = Math.min(ao, 1 - 0.38 * Math.exp(-dist / 0.32))
      }

      // 3. Warm retail showcase & arrival cove floor spill
      let spill = 0
      for (const store of storefronts) {
        const side = store.faces !== 'south'
        const along = side ? store.z : store.x
        const inwardOffset = store.faces === 'east' || store.faces === 'south' ? -0.19 : 0.19
        const facePos = (side ? store.entrance[0] : store.entrance[1]) + inwardOffset
        const dStore = side
          ? boxDistance(x, z, facePos, facePos, along[0] + 0.8, along[1] - 0.8)
          : boxDistance(x, z, along[0] + 0.8, along[1] - 0.8, facePos, facePos)
        spill = Math.max(spill, 0.72 * Math.exp(-dStore / 2.9))
      }
      // Subtle arrival lobby twin cove floor spill & fountain warm rim bounce
      const dFountainGlow = Math.abs(Math.hypot(x, z) - (atriumFountainFootprint.outerRadius + 0.3))
      spill = Math.max(spill, 0.28 * Math.exp(-dFountainGlow / 1.85))
      if (z > 26.5) {
        const dCove = Math.min(Math.abs(x + 8.0), Math.abs(x - 8.0))
        const endFade = Math.max(0, Math.min(1, (z - 27) / 2.5, (40 - z) / 2.5))
        spill = Math.max(spill, 0.42 * Math.exp(-dCove / 2.6) * endFade)
      }

      const idx = (j * size + i) * 4
      data[idx] = Math.round(Math.min(1, Math.max(0, skyVis)) * 255)
      data[idx + 1] = Math.round(Math.min(1, Math.max(0, ao)) * 255)
      data[idx + 2] = Math.round(Math.min(1, Math.max(0, spill)) * 255)
      data[idx + 3] = 255
    }
  }

  return data
}

export function createAtriumPlanLighting(data = bakeAtriumPlanLighting()) {
  const texture = new DataTexture(data, size, size, RGBAFormat)
  texture.name = 'Atrium plan daylight and contact occlusion'
  texture.minFilter = LinearMipmapLinearFilter
  texture.magFilter = LinearFilter
  texture.generateMipmaps = true
  texture.needsUpdate = true
  return texture
}
