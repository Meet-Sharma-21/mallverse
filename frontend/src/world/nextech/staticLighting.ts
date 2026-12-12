import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RedFormat, RGBAFormat, type MeshStandardMaterial } from 'three'
import { layout } from './layout'

export const shelfLights = {
  backingY: 2.04, backingHeight: 2.43, headerY: 3.14,
  levels: [1.0, 1.82], underShelf: 0.048,
} as const

function filtered(texture: DataTexture, name: string) {
  texture.name = name
  texture.minFilter = LinearMipmapLinearFilter
  texture.magFilter = LinearFilter
  texture.generateMipmaps = true
  texture.needsUpdate = true
  return texture
}

// Store linear irradiance, not display colours. StandardMaterial applies it to the BRDF.
function lightMap(name: string, sample: (u: number, v: number) => number, warmth: number) {
  const size = 128
  const pixels = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const value = Math.min(1, sample((x + 0.5) / size, (y + 0.5) / size)) * 255
      pixels.set([value, value * (1 - warmth / 2), value * (1 - warmth), 255], (y * size + x) * 4)
    }
  }
  return filtered(new DataTexture(pixels, size, size, RGBAFormat), name)
}

export function shelfWash() {
  const { headerY, backingY, backingHeight, levels, underShelf } = shelfLights
  const strips = [headerY, ...levels.map(y => y - underShelf)]
  return lightMap('Shelf strip spill', (u, v) => {
    const y = backingY + (v - 0.5) * backingHeight
    // The strips stop short of the ends of each bay and face downwards.
    const endFade = Math.min(1, Math.min(u, 1 - u) / 0.09)
    let spill = 0
    for (const strip of strips) {
      const below = strip - y
      spill += below >= 0 ? Math.exp(-below / 0.48) : 0.12 * Math.exp(below / 0.055)
    }
    return 0.06 + 0.88 * spill * endFade
  }, 0.23)
}

export function ceilingWash(width: number, depth: number) {
  const map = lightMap('Ceiling cove bounce', (u, v) => {
    const edge = Math.min(Math.min(u, 1 - u) * width, Math.min(v, 1 - v) * depth)
    return 0.055 + 0.8 * Math.exp(-edge / 0.45)
  }, 0.30)
  // The existing extrusion carries metric UVs centred at its origin.
  map.repeat.set(1 / width, 1 / depth)
  map.offset.set(0.5, 0.5)
  return map
}

export interface Footprint { x: number; z: number; width: number; depth: number; radius: number }

export function applyFloorLighting(stone: MeshStandardMaterial, feet: Footprint[]) {
  const size = 512
  const pixels = new Uint8Array(size * size).fill(255)
  const { width, depth } = layout
  for (const foot of feet) {
    // Rounded rectangle distance in metres. Only visit the neighbourhood of this plinth.
    const margin = 0.85
    const halfW = foot.width / 2, halfD = foot.depth / 2
    const toX = (x: number) => Math.floor((x / width + 0.5) * size)
    const toZ = (z: number) => Math.floor((z / depth + 0.5) * size)
    for (let j = Math.max(0, toZ(foot.z - halfD - margin)); j <= Math.min(size - 1, toZ(foot.z + halfD + margin)); j++) {
      for (let i = Math.max(0, toX(foot.x - halfW - margin)); i <= Math.min(size - 1, toX(foot.x + halfW + margin)); i++) {
        const dx = Math.abs(((i + 0.5) / size - 0.5) * width - foot.x) - halfW + foot.radius
        const dz = Math.abs(((j + 0.5) / size - 0.5) * depth - foot.z) - halfD + foot.radius
        const distance = Math.max(0, Math.hypot(Math.max(0, dx), Math.max(0, dz)) + Math.min(0, Math.max(dx, dz)) - foot.radius)
        const shade = 0.43 * Math.exp(-distance / 0.09) + 0.31 * Math.exp(-distance / 0.27)
        const index = j * size + i
        pixels[index] = Math.min(pixels[index], 255 * (1 - shade))
      }
    }
  }
  stone.aoMap = filtered(new DataTexture(pixels, size, size, RedFormat), 'Plinth contact occlusion')
  const surfaceUV = stone.onBeforeCompile
  const baseKey = stone.customProgramCacheKey()
  stone.customProgramCacheKey = () => baseKey + '-floor-lighting'
  stone.onBeforeCompile = (shader, renderer) => {
    surfaceUV.call(stone, shader, renderer)
    shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', `
      #include <project_vertex>
      vec3 zonePosition = (instanceMatrix * vec4(transformed, 1.0)).xyz;
      vAoMapUv = zonePosition.y < 0.03
        ? zonePosition.xz / vec2(${width.toFixed(1)}, ${depth.toFixed(1)}) + 0.5 : vec2(0.0);
    `)
    shader.fragmentShader = shader.fragmentShader.replace('#include <roughnessmap_fragment>', `
      #include <roughnessmap_fragment>
      roughnessFactor = min(1.0, sqrt(roughnessFactor * roughnessFactor + 0.045));
    `).replace('#include <aomap_fragment>', `
      #include <aomap_fragment>
      // The broad area sources have no shadow maps. Mask their spill at plinth contact.
      reflectedLight.directDiffuse *= mix(1.0, ambientOcclusion, 0.65);
      reflectedLight.directSpecular *= mix(1.0, ambientOcclusion, 0.65);
    `)
  }
}
