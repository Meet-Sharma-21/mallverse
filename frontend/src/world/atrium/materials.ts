import {
  DoubleSide, FrontSide, LinearFilter, LinearMipmapLinearFilter, MeshPhysicalMaterial,
  MeshStandardMaterial, NoColorSpace, RepeatWrapping, SRGBColorSpace, Texture, Vector2,
  type Matrix4,
} from 'three'
import { applyAtriumGlassShader, applyAtriumMaterialShader, type GeometryShape } from './surfaceUV'

const palette = {
  // Natural Marble012 (Calacatta / ivory-white with grey veining) — minimal warm-neutral tint
  marble: {
    color: '#f5f1ea', roughness: 0.16, metalness: 0.02,
    clearcoat: 0.78, clearcoatRoughness: 0.10, ior: 1.54, reflectivity: 0.86, envMapIntensity: 1.25,
  },
  // Natural Marble008 (Light Emperador warm beige/brown with contrasting veins)
  emperador: {
    color: '#faf4ec', roughness: 0.18, metalness: 0.02,
    clearcoat: 0.74, clearcoatRoughness: 0.12, ior: 1.54, reflectivity: 0.82, envMapIntensity: 1.20,
  },
  ivory: { color: '#dfd4c4', roughness: 0.68, metalness: 0, envMapIntensity: 0.75 },
  paving: { color: '#b4a895', roughness: 0.56, metalness: 0.02, envMapIntensity: 0.72 },
  pearl: { color: '#efe8dd', roughness: 0.48, metalness: 0, envMapIntensity: 0.92 },
  champagne: { color: '#d7b788', metalness: 0.90, roughness: 0.20, envMapIntensity: 1.40 },
  bronze: { color: '#6b594b', metalness: 0.84, roughness: 0.28, envMapIntensity: 1.30 },
  recess: { color: '#262928', roughness: 0.88, metalness: 0.04, envMapIntensity: 0.42 },
  infill: { color: '#7c776a', roughness: 0.42, metalness: 0.36, envMapIntensity: 0.95 },
  limestone: { color: '#c8b9a3', roughness: 0.74, metalness: 0, envMapIntensity: 0.72 },
  walnut: { color: '#8a6040', roughness: 0.40, metalness: 0.02, envMapIntensity: 0.86 },
  showcaseWarm: { color: '#46372c', roughness: 0.48, metalness: 0.08, envMapIntensity: 0.85 },
  showcaseCool: { color: '#393d40', roughness: 0.46, metalness: 0.12, envMapIntensity: 0.88 },
  glass: {
    color: '#c7ddd9', opacity: 0.10, transparent: true, depthWrite: false,
    forceSinglePass: true, roughness: 0.03, metalness: 0.08,
    clearcoat: 1.0, clearcoatRoughness: 0.03, ior: 1.54, reflectivity: 0.92, envMapIntensity: 1.85,
  },
  diffuser: { color: '#fff2dc', emissive: '#ffe0b3', emissiveIntensity: 0.95, roughness: 0.68 },
} as const

export type Finish = keyof typeof palette
type MapSlot = 'map' | 'normalMap' | 'roughnessMap'
type TextureSet = 'marbleWhite' | 'marbleEmperador' | 'limestone' | 'metal'

const texturePaths: Record<TextureSet, Partial<Record<MapSlot, string>>> = {
  marbleWhite: {
    map: 'marble012/Marble012_1K-JPG_Color.jpg',
    normalMap: 'marble012/Marble012_1K-JPG_NormalGL.jpg',
    roughnessMap: 'marble012/Marble012_1K-JPG_Roughness.jpg',
  },
  marbleEmperador: {
    map: 'marble008/Marble008_1K-JPG_Color.jpg',
    normalMap: 'marble008/Marble008_1K-JPG_NormalGL.jpg',
    roughnessMap: 'marble008/Marble008_1K-JPG_Roughness.jpg',
  },
  limestone: {
    map: 'limestone/limestone-albedo-1k.jpg',
    normalMap: 'limestone/limestone-normal-1k.jpg',
    roughnessMap: 'limestone/limestone-roughness-1k.jpg',
  },
  metal: {
    map: 'metal009/Metal009_1K-JPG_Color.jpg',
    normalMap: 'metal009/Metal009_1K-JPG_NormalGL.jpg',
    roughnessMap: 'metal009/Metal009_1K-JPG_Roughness.jpg',
  },
}

type MaterialBinding = {
  set: TextureSet
  slots: readonly MapSlot[]
  repeat: number
  normalStrength: number
  brushing?: 'long-axis'
}

const bindings: Partial<Record<Finish, MaterialBinding>> = {
  marble: {
    set: 'marbleWhite', slots: ['map', 'normalMap', 'roughnessMap'],
    repeat: 4.0, normalStrength: 0.14,
  },
  emperador: {
    set: 'marbleEmperador', slots: ['map', 'normalMap', 'roughnessMap'],
    repeat: 3.4, normalStrength: 0.16,
  },
  limestone: {
    set: 'limestone', slots: ['map', 'normalMap', 'roughnessMap'],
    repeat: 1.4, normalStrength: 0.28,
  },
  paving: {
    set: 'limestone', slots: ['map', 'normalMap', 'roughnessMap'],
    repeat: 1.6, normalStrength: 0.22,
  },
  ivory: {
    set: 'limestone', slots: ['map', 'normalMap', 'roughnessMap'],
    repeat: 2.4, normalStrength: 0.10,
  },
  pearl: {
    set: 'limestone', slots: ['map', 'normalMap', 'roughnessMap'],
    repeat: 2.6, normalStrength: 0.07,
  },
  champagne: {
    set: 'metal', slots: ['map', 'normalMap', 'roughnessMap'],
    repeat: 0.85, normalStrength: 0.22, brushing: 'long-axis',
  },
  bronze: {
    set: 'metal', slots: ['map', 'normalMap', 'roughnessMap'],
    repeat: 0.85, normalStrength: 0.22, brushing: 'long-axis',
  },
  infill: {
    set: 'metal', slots: ['normalMap', 'roughnessMap'],
    repeat: 1.1, normalStrength: 0.12, brushing: 'long-axis',
  },
}

export type FloorUniforms = {
  tFloorReflection: { value: Texture }
  tFloorReflectionMatrix: { value: Matrix4 }
  tAtriumPlan: { value: Texture }
}

const MAX_TEXTURE_DIM = 1024

export function createAtriumMaterial(
  finish: Finish,
  shape: GeometryShape,
  planTexture?: Texture,
  floorUniforms?: FloorUniforms,
  options?: { medallionOnly?: boolean; underwater?: { uTime: { value: number } } },
): MeshStandardMaterial {
  if (finish === 'marble' || finish === 'emperador') {
    const material = new MeshPhysicalMaterial({ ...palette[finish], side: FrontSide })
    material.normalScale = new Vector2().setScalar(bindings[finish]!.normalStrength)
    applyAtriumMaterialShader(material, {
      finish,
      shape,
      repeat: bindings[finish]!.repeat,
      mode: finish === 'marble' ? 'calacatta-marble' : 'emperador-marble',
      planTexture,
      floorUniforms,
      medallionOnly: options?.medallionOnly,
      underwater: options?.underwater,
    })
    return material
  }

  if (finish === 'glass') {
    const material = new MeshPhysicalMaterial({ ...palette.glass, side: DoubleSide })
    applyAtriumGlassShader(material)
    return material
  }

  const material = new MeshStandardMaterial({ ...palette[finish], side: FrontSide })
  const binding = bindings[finish]

  if (binding) {
    material.normalScale = new Vector2().setScalar(binding.normalStrength)
    applyAtriumMaterialShader(material, {
      finish,
      shape,
      repeat: binding.repeat,
      brushing: binding.brushing,
      planTexture: finish === 'paving' ? planTexture : undefined,
      mode: finish === 'champagne' || finish === 'bronze' || finish === 'infill'
        ? 'brushed-metal'
        : finish === 'limestone' || finish === 'paving'
          ? 'honed-stone'
          : 'architectural-plaster',
    })
  } else if (finish === 'walnut') {
    applyAtriumMaterialShader(material, {
      finish,
      shape,
      repeat: 1.0,
      mode: 'walnut-grain',
    })
  } else if (finish === 'showcaseWarm' || finish === 'showcaseCool') {
    applyAtriumMaterialShader(material, {
      finish,
      shape,
      repeat: 1.0,
      mode: 'storefront-showcase',
    })
  }

  return material
}

function loadBoundedImage(url: string): Promise<HTMLImageElement | HTMLCanvasElement | null> {
  return new Promise(resolve => {
    const img = new Image()
    img.decoding = 'async'
    img.onload = () => {
      if (img.naturalWidth <= MAX_TEXTURE_DIM && img.naturalHeight <= MAX_TEXTURE_DIM) {
        resolve(img)
        return
      }
      const scale = Math.min(MAX_TEXTURE_DIM / img.naturalWidth, MAX_TEXTURE_DIM / img.naturalHeight)
      const width = Math.max(1, Math.round(img.naturalWidth * scale))
      const height = Math.max(1, Math.round(img.naturalHeight * scale))
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        resolve(img)
        return
      }
      ctx.drawImage(img, 0, 0, width, height)
      resolve(canvas)
    }
    img.onerror = () => resolve(null)
    img.src = url
  })
}

export function loadAtriumMaterials(
  materials: ReadonlyMap<string, { finish: Finish; material: MeshStandardMaterial }>,
  anisotropy: number,
  onReady: () => void,
  shared?: ReadonlyMap<string, Promise<Texture | null>>,
) {
  let disposed = false
  const owned = new Set<Texture>()
  const pending = new Map<string, Promise<Texture | null>>()

  function loadTexture(path: string, slot: MapSlot): Promise<Texture | null> {
    let request = shared?.get(path) ?? pending.get(path)
    if (!request) {
      const url = `${import.meta.env.BASE_URL}textures/materials/${path}`
      request = loadBoundedImage(url).then(source => {
        if (disposed || !source) return null
        const texture = new Texture(source)
        texture.name = path
        texture.colorSpace = slot === 'map' ? SRGBColorSpace : NoColorSpace
        texture.wrapS = texture.wrapT = RepeatWrapping
        texture.minFilter = LinearMipmapLinearFilter
        texture.magFilter = LinearFilter
        texture.anisotropy = anisotropy
        texture.generateMipmaps = true
        texture.needsUpdate = true
        owned.add(texture)
        return texture
      }).catch(() => null)
      pending.set(path, request)
    }
    return request
  }

  const jobs: Promise<boolean>[] = []
  for (const { finish, material } of materials.values()) {
    const binding = bindings[finish]
    if (!binding) continue
    const setPaths = texturePaths[binding.set]
    jobs.push(
      Promise.all(
        binding.slots.map(async slot => {
          const path = setPaths[slot]
          return [slot, path ? await loadTexture(path, slot) : null] as const
        }),
      ).then(channels => {
        if (disposed) return false
        let updated = false
        for (const [slot, texture] of channels) {
          if (texture) {
            material[slot] = texture
            updated = true
          }
        }
        if (updated) material.needsUpdate = true
        return updated
      }),
    )
  }

  void Promise.all(jobs).then(() => {
    if (!disposed) onReady()
  })

  return () => {
    disposed = true
    for (const texture of owned) texture.dispose()
    owned.clear()
    pending.clear()
  }
}
