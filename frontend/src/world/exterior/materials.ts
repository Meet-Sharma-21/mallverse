import {
  DoubleSide, LinearFilter, LinearMipmapLinearFilter, MeshPhysicalMaterial, MeshStandardMaterial,
  NoColorSpace, RepeatWrapping, ShaderChunk, SRGBColorSpace, TextureLoader, Vector2, type Texture,
} from 'three'
import { pavingMapBounds } from './plazaOcclusion'
import { exteriorLayout } from './layout'

const finishes = {
  limestone: { color: '#dfd2bc', roughness: 0.9 },
  reveal: { color: '#46423e', roughness: 0.72 },
  bronze: { color: '#d4af85', metalness: 0.85, roughness: 0.45 },
  copper: { color: '#92745c', metalness: 0.67, roughness: 0.52 },
  glazing: { color: '#30454a', metalness: 0, roughness: 0.11 },
  frame: { color: '#49565b', metalness: 0.58, roughness: 0.47 },
  roof: { color: '#a49e92', roughness: 0.8 },
  paving: { color: '#c4b9a7', roughness: 0.94 },
  inlay: { color: '#9b8e7b', roughness: 0.85, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 },
  planting: { color: '#514b38', roughness: 1 },
  light: { color: '#ebe3d8', emissive: '#ffebc8', emissiveIntensity: 0.9 },
} as const

export type Finish = keyof typeof finishes
type MapSlot = 'map' | 'normalMap' | 'roughnessMap' | 'metalnessMap'

const maps = {
  limestone: {
    map: 'limestone/limestone-albedo-1k.jpg',
    normalMap: 'limestone/limestone-normal-1k.jpg',
    roughnessMap: 'limestone/limestone-roughness-1k.jpg',
  },
  granite: {
    map: 'granite-tile-03/granite_tile_03_diff_1k.jpg',
    normalMap: 'granite-tile-03/granite_tile_03_nor_gl_1k.jpg',
    roughnessMap: 'granite-tile-03/granite_tile_03_rough_1k.jpg',
  },
  metal: {
    map: 'metal009/Metal009_1K-JPG_Color.jpg',
    normalMap: 'metal009/Metal009_1K-JPG_NormalGL.jpg',
    roughnessMap: 'metal009/Metal009_1K-JPG_Roughness.jpg',
    metalnessMap: 'metal009/Metal009_1K-JPG_Metalness.jpg',
  },
} satisfies Record<string, Partial<Record<MapSlot, string>>>

type MaterialProfile = {
  set: keyof typeof maps
  repeat: number
  colourWeight: number
  colourGain?: number
  normalStrength: number
}

const profiles: Partial<Record<Finish, MaterialProfile>> = {
  limestone: { set: 'limestone', repeat: 0.85, colourWeight: 0.42, normalStrength: 0.28 },
  paving: { set: 'granite', repeat: 1, colourWeight: 0.62, colourGain: 4.3, normalStrength: 0.38 },
  bronze: { set: 'metal', repeat: 0.7, colourWeight: 0.28, normalStrength: 0.22 },
  copper: { set: 'metal', repeat: 0.7, colourWeight: 0.28, normalStrength: 0.23 },
  frame: { set: 'metal', repeat: 0.7, colourWeight: 0.24, normalStrength: 0.20 },
}

export function textureProfile(finish: Finish) {
  return profiles[finish]
}

export function createExteriorMaterial(finish: Finish) {
  const parameters = { ...finishes[finish], side: DoubleSide }
  if (finish === 'glazing') {
    // Reflective dielectric over an opaque tinted backing. Keep unfinished
    // rooms concealed and use the existing filtered daylight environment.
    return new MeshPhysicalMaterial({ ...parameters, ior: 1.48,
      clearcoat: 0.85, clearcoatRoughness: 0.075 })
  }
  const material = new MeshStandardMaterial(parameters)
  const profile = textureProfile(finish)
  if (!profile) return material

  material.normalScale = new Vector2().setScalar(profile.normalStrength)
  material.vertexColors = finish === 'limestone'
  material.onBeforeCompile = shader => {
    // Part sizes are encoded by the shared unit cube's instance matrix. Stone
    // uses physical face metres; brushed metal follows each part's long axis.
    const paving = finish === 'paving' ? `
      if ( abs( normal.y ) > 0.5 ) {
        vec3 site = ( instanceMatrix * vec4( position, 1.0 ) ).xyz;
        surfaceUv = vec2( ( site.x - ${exteriorLayout.plaza.x[0].toFixed(1)} ) / 3.0,
          ( ${exteriorLayout.plaza.z[0].toFixed(1)} - site.z ) / 2.0 );
      }
    ` : ''
    const brushing = profile.set === 'metal' ? `
      if ( side.y > side.x ) surfaceUv = vec2( surfaceUv.y, -surfaceUv.x );
    ` : ''
    const instanceUv = `
      vec2 surfaceUv = uv;
      #ifdef USE_INSTANCING
        vec3 size = vec3( length( instanceMatrix[0].xyz ), length( instanceMatrix[1].xyz ),
          length( instanceMatrix[2].xyz ) );
        vec2 side = abs( normal.x ) > 0.5 ? size.zy :
          ( abs( normal.y ) > 0.5 ? size.xz : size.xy );
        surfaceUv *= side / ${profile.repeat.toFixed(2)};
        ${brushing}
        ${paving}
      #endif
    `
    const { x, z, width, depth } = pavingMapBounds
    const contactUv = finish === 'paving' ? `
      #ifdef USE_AOMAP
        vec2 plan = (instanceMatrix * vec4(position, 1.0)).xz;
        vAoMapUv = (plan - vec2(${x.toFixed(1)}, ${z.toFixed(1)})) / vec2(${width.toFixed(1)}, ${depth.toFixed(1)});
      #endif
    ` : ''
    shader.vertexShader = shader.vertexShader.replace('#include <uv_vertex>',
      instanceUv + ShaderChunk.uv_vertex.replace(/\b(?:NORMALMAP|ROUGHNESSMAP|METALNESSMAP|MAP)_UV\b/g, 'surfaceUv') + contactUv)
    // Lift the scanned granite's dark base in linear space while keeping its
    // original mineral contrast. The material tint supplies the warm palette.
    const gain = (profile.colourGain ?? 1).toFixed(2)
    shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>',
      ShaderChunk.map_fragment.replace('diffuseColor *= sampledDiffuseColor;',
        `diffuseColor.rgb *= mix(vec3(1.0), sampledDiffuseColor.rgb * ${gain}, ${profile.colourWeight.toFixed(2)});`))
  }
  material.customProgramCacheKey = () => finish
  return material
}

export function loadExteriorMaterials(materials: ReadonlyMap<Finish, MeshStandardMaterial>, anisotropy: number,
  invalidate: () => void,
) {
  let disposed = false
  const owned = new Set<Texture>()
  const loader = new TextureLoader()
  const pending = new Map<string, Promise<Texture | null>>()
  function load(path: string, slot: MapSlot) {
    let request = pending.get(path)
    if (!request) {
      request = loader.loadAsync(`${import.meta.env.BASE_URL}textures/materials/${path}`).then(texture => {
        if (disposed) { texture.dispose(); return null }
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

  for (const [finish, material] of materials) {
    const profile = textureProfile(finish)
    if (!profile) continue
    const entries = Object.entries(maps[profile.set]) as [MapSlot, string][]
    // Apply each material's available channels together to avoid partial flashes.
    void Promise.all(entries.map(async ([slot, path]) => [slot, await load(path, slot)] as const))
      .then(channels => {
        if (disposed) return
        for (const [slot, texture] of channels) material[slot] = texture
        material.needsUpdate = true
        invalidate()
      })
  }

  return {
    pending,
    dispose() {
      disposed = true
      for (const texture of owned) texture.dispose()
      owned.clear()
      pending.clear()
    },
  }
}
