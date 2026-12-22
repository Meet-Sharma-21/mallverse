import {
  BufferGeometry, Color, DataTexture, DoubleSide,
  ExtrudeGeometry, Float32BufferAttribute, Group, InstancedMesh, LatheGeometry,
  LinearFilter, LinearMipmapLinearFilter, Matrix4, Mesh, MeshDepthMaterial,
  MeshStandardMaterial, Quaternion, RGBADepthPacking, RepeatWrapping, RGBAFormat,
  Shape, SRGBColorSpace, Texture, Vector2, Vector3, type Material,
} from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js'
import { atriumLandscapingPlacements, type PlanterPlacement, type PlanterStyle } from './layout'
import { createAtriumMaterial, type Finish } from './materials'

export type LandscapingResult = {
  group: Group
  dispose: () => void
}

type BatchedPrimitive = {
  geometry: BufferGeometry
  material: Material
  transforms: { matrix: Matrix4; color: Color }[]
  castShadow: boolean
  receiveShadow: boolean
  name: string
}

type PlanterGeometryParts = Record<'bronze' | 'emperador' | 'body' | 'champagne' | 'marble' | 'soil', BufferGeometry>

const UNIT_SCALE = new Vector3(1, 1, 1)

// Apply 1:1 world-metre triplanar UVs on bevelled architectural stone/metal geometry.
function applyMetricPlanarUVs(geo: BufferGeometry, uvScale = 1) {
  const nonIdx = geo.index ? geo.toNonIndexed() : geo
  nonIdx.computeVertexNormals()
  const pos = nonIdx.getAttribute('position')
  const norm = nonIdx.getAttribute('normal')
  const uvs = new Float32Array(pos.count * 2)

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i)
    const y = pos.getY(i)
    const z = pos.getZ(i)
    const nx = norm.getX(i)
    const ny = norm.getY(i)
    const nz = norm.getZ(i)
    if (Math.abs(ny) > 0.72) {
      uvs[i * 2] = x / uvScale
      uvs[i * 2 + 1] = z / uvScale
    } else {
      const horizLen = Math.hypot(nx, nz) || 1
      const tx = -nz / horizLen
      const tz = nx / horizLen
      uvs[i * 2] = (x * tx + z * tz) / uvScale
      uvs[i * 2 + 1] = y / uvScale
    }
  }
  nonIdx.setAttribute('uv', new Float32BufferAttribute(uvs, 2))
  if (nonIdx !== geo) geo.dispose()
  return mergeVertices(nonIdx, 1e-4)
}

function makeChamferedShape(width: number, depth: number, chamfer: number, hollowInset = 0) {
  const hx = width / 2
  const hz = depth / 2
  const c = Math.min(chamfer, hx * 0.45, hz * 0.45)
  const s = new Shape()
  s.moveTo(-hx + c, -hz)
  s.lineTo(hx - c, -hz)
  s.lineTo(hx, -hz + c)
  s.lineTo(hx, hz - c)
  s.lineTo(hx - c, hz)
  s.lineTo(-hx + c, hz)
  s.lineTo(-hx, hz - c)
  s.lineTo(-hx, -hz + c)
  s.closePath()

  if (hollowInset > 0) {
    const ihx = hx - hollowInset
    const ihz = hz - hollowInset
    const ic = Math.max(0.04, c * 0.65)
    const hole = new Shape()
    hole.moveTo(-ihx + ic, -ihz)
    hole.lineTo(-ihx, -ihz + ic)
    hole.lineTo(-ihx, ihz - ic)
    hole.lineTo(-ihx + ic, ihz)
    hole.lineTo(ihx - ic, ihz)
    hole.lineTo(ihx, ihz - ic)
    hole.lineTo(ihx, -ihz + ic)
    hole.lineTo(ihx - ic, -ihz)
    hole.closePath()
    s.holes.push(hole)
  }
  return s
}

function extrudeLayer(
  width: number,
  depth: number,
  chamfer: number,
  yBottom: number,
  height: number,
  bevelSize = 0.015,
  hollowInset = 0,
): BufferGeometry {
  const bevel = Math.min(bevelSize, height * 0.25)
  const shape = makeChamferedShape(width - bevel * 2, depth - bevel * 2, Math.max(0.03, chamfer - bevel), hollowInset)
  const raw = new ExtrudeGeometry(shape, {
    depth: Math.max(0.005, height - bevel * 2),
    bevelEnabled: bevel > 0.001,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 1,
    curveSegments: 1,
  })
  raw.rotateX(-Math.PI / 2)
  raw.translate(0, yBottom + bevel, 0)
  return applyMetricPlanarUVs(raw, 1)
}

function createSoilDataTexture(): DataTexture {
  const size = 128
  const data = new Uint8Array(size * size * 4)
  let seed = 9371
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 2 ** 32
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const n1 = Math.sin(x * 0.43 + y * 0.17) * Math.cos(y * 0.39 - x * 0.13) * 0.5 + 0.5
      const n2 = next()
      const bark = Math.sin(x * 0.85 - y * 0.62) > 0.55
      const pebble = n2 > 0.91 ? 1 : 0
      const shade = pebble ? 1.0 : 0.72 + n1 * 0.34 + n2 * 0.24 - (bark ? 0.14 : 0)
      const baseR = pebble ? 152 + n2 * 44 : 52 * shade + n2 * 16
      const baseG = pebble ? 142 + n2 * 40 : 41 * shade + n2 * 12
      const baseB = pebble ? 126 + n2 * 34 : 30 * shade + n2 * 9
      const idx = (y * size + x) * 4
      data[idx] = Math.min(255, Math.round(baseR))
      data[idx + 1] = Math.min(255, Math.round(baseG))
      data[idx + 2] = Math.min(255, Math.round(baseB))
      data[idx + 3] = 255
    }
  }
  const tex = new DataTexture(data, size, size, RGBAFormat)
  tex.name = 'Planter organic humus and limestone gravel'
  tex.colorSpace = SRGBColorSpace
  tex.wrapS = tex.wrapT = RepeatWrapping
  tex.repeat.set(3.5, 3.5)
  tex.minFilter = LinearMipmapLinearFilter
  tex.magFilter = LinearFilter
  tex.generateMipmaps = true
  tex.needsUpdate = true
  return tex
}

function makeSoilMound(width: number, depth: number, chamfer: number, soilY: number, isRound = false): BufferGeometry {
  if (isRound) {
    const r = width * 0.42
    // Outward-to-center order produces upward (+Y) LatheGeometry surface normals.
    const lathe = new LatheGeometry(
      [new Vector2(r, soilY - 0.01), new Vector2(r * 0.55, soilY + 0.015), new Vector2(0.001, soilY + 0.03)],
      28,
    )
    return applyMetricPlanarUVs(lathe, 1)
  }
  const raw = extrudeLayer(width - 0.16, depth - 0.16, Math.max(0.05, chamfer - 0.06), soilY - 0.04, 0.045, 0.012)
  return raw
}

function buildPlanterGeometries(style: PlanterStyle): { parts: PlanterGeometryParts; soilY: number } {
  if (style === 'arrival-cylinder') {
    const soilY = 0.67
    const makeLatheBand = (pts: readonly [number, number][]) => {
      const geo = new LatheGeometry(pts.map(([r, y]) => new Vector2(r, y)), 28)
      return applyMetricPlanarUVs(geo, 1)
    }
    return {
      soilY,
      parts: {
        bronze: makeLatheBand([
          [0.54, 0.00], [0.54, 0.06], [0.58, 0.075], [0.58, 0.08],
        ]),
        emperador: makeLatheBand([
          [0.58, 0.07], [0.64, 0.08], [0.64, 0.17], [0.61, 0.19], [0.57, 0.19],
        ]),
        body: makeLatheBand([
          [0.57, 0.19], [0.615, 0.21], [0.635, 0.44], [0.645, 0.615], [0.61, 0.625],
        ]),
        champagne: makeLatheBand([
          [0.642, 0.615], [0.654, 0.62], [0.654, 0.652], [0.642, 0.656],
        ]),
        marble: makeLatheBand([
          [0.645, 0.655], [0.69, 0.675], [0.69, 0.728], [0.665, 0.74],
          [0.575, 0.74], [0.558, 0.725], [0.558, 0.65],
        ]),
        soil: makeSoilMound(1.38, 1.38, 0, soilY, true),
      },
    }
  }

  const specs: Record<Exclude<PlanterStyle, 'arrival-cylinder'>, {
    w: number; d: number; chamfer: number; h: number; inset: number; soilY: number
  }> = {
    'courtyard-octagon': { w: 2.08, d: 2.08, chamfer: 0.44, h: 0.82, inset: 0.15, soilY: 0.74 },
    'perimeter-trough': { w: 1.90, d: 0.88, chamfer: 0.18, h: 0.44, inset: 0.11, soilY: 0.37 },
    'gallery-trough': { w: 2.16, d: 0.86, chamfer: 0.17, h: 0.50, inset: 0.11, soilY: 0.43 },
    'balcony-square': { w: 1.12, d: 1.12, chamfer: 0.20, h: 0.54, inset: 0.12, soilY: 0.47 },
  }
  const s = specs[style]
  const toeH = Math.min(0.075, s.h * 0.13)
  const plinthH = Math.min(0.11, s.h * 0.18)
  const capH = 0.075
  const trimH = 0.032
  const bodyY0 = toeH + plinthH
  const bodyY1 = s.h - capH - trimH

  const bronzeToe = extrudeLayer(s.w - 0.12, s.d - 0.12, Math.max(0.06, s.chamfer - 0.05), 0, toeH, 0.008)
  const bronzeLiner = extrudeLayer(
    s.w - s.inset * 2 + 0.02,
    s.d - s.inset * 2 + 0.02,
    Math.max(0.04, s.chamfer * 0.55),
    s.soilY - 0.015,
    0.045,
    0.006,
    0.04,
  )
  const bronzeMerged = mergeGeometries([bronzeToe, bronzeLiner])
  bronzeToe.dispose()
  bronzeLiner.dispose()

  const emperador = extrudeLayer(s.w - 0.04, s.d - 0.04, Math.max(0.07, s.chamfer - 0.02), toeH - 0.005, plinthH + 0.01, 0.018)
  const body = extrudeLayer(s.w - 0.08, s.d - 0.08, Math.max(0.07, s.chamfer - 0.03), bodyY0, bodyY1 - bodyY0 + 0.01, 0.016)
  const champagne = extrudeLayer(s.w - 0.05, s.d - 0.05, Math.max(0.07, s.chamfer - 0.02), bodyY1, trimH + 0.006, 0.008)
  const marble = extrudeLayer(s.w, s.d, s.chamfer, bodyY1 + trimH, capH, 0.018, s.inset)
  const soil = makeSoilMound(s.w, s.d, s.chamfer, s.soilY, false)

  return {
    soilY: s.soilY,
    parts: {
      bronze: bronzeMerged,
      emperador,
      body,
      champagne,
      marble,
      soil,
    },
  }
}

function createFoliageDepthMaterial(mat: MeshStandardMaterial) {
  return new MeshDepthMaterial({
    depthPacking: RGBADepthPacking,
    map: mat.map,
    alphaTest: mat.alphaTest || 0.44,
    side: DoubleSide,
  })
}

function calibrateBotanicalMaterial(
  mat: Material,
  species: 'pachira' | 'specimen' | 'calathea' | 'anthurium' | 'variegated' | 'fern',
  anisotropy: number,
  ownedDisposables: Set<{ dispose(): void }>,
  depthMaterials: Map<Material, MeshDepthMaterial>,
) {
  if (!(mat instanceof MeshStandardMaterial)) return
  for (const tex of [mat.map, mat.normalMap, mat.roughnessMap, mat.aoMap]) {
    if (tex) tex.anisotropy = anisotropy
  }

  const isLeaf = mat.alphaTest > 0 || mat.name.includes('leaves') || mat.name.includes('foliage') || mat.name.includes('fern')
  if (!isLeaf) {
    mat.metalness = 0
    mat.roughness = Math.max(0.84, mat.roughness)
    mat.envMapIntensity = 0.62
    mat.color.set('#e8e4dc')
    mat.needsUpdate = true
    return
  }

  mat.alphaTest = 0.44
  mat.transparent = false
  mat.side = DoubleSide
  mat.metalness = 0
  mat.envMapIntensity = 0.92
  mat.color.set(species === 'fern' ? '#cdd7c0' : '#eaede3')

  const depthMat = createFoliageDepthMaterial(mat)
  depthMaterials.set(mat, depthMat)
  ownedDisposables.add(depthMat)

  // Subtle backlit foliage skylight translucency without artificial neon saturation.
  mat.customProgramCacheKey = () => `atrium-foliage-${species}`
  mat.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      `
        #include <emissivemap_fragment>
        vec3 skyDir = normalize(vec3(-0.38, 0.86, 0.32));
        float backScatter = pow(max(0.0, dot(-vNormal, skyDir)) * 0.55 + max(0.0, vNormal.y) * 0.45, 1.4);
        totalEmissiveRadiance += diffuseColor.rgb * (0.045 + 0.13 * backScatter);
      `,
    )
  }
  mat.needsUpdate = true
}

function makeMatrix(x: number, y: number, z: number, yaw: number, sx: number, sy = sx, sz = sx) {
  const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), yaw)
  return new Matrix4().compose(new Vector3(x, y, z), q, new Vector3(sx, sy, sz))
}

export function buildLandscaping(
  planLighting: Texture,
  materials: Map<string, { finish: Finish; material: MeshStandardMaterial }>,
  anisotropy: number,
  onReady: () => void,
  fern?: Promise<Group | undefined>,
): LandscapingResult {
  const group = new Group()
  group.name = 'Grand Atrium landscaping'

  const ownedGeos: BufferGeometry[] = []
  const ownedDisposables = new Set<{ dispose(): void }>()
  const ownedInstanced: InstancedMesh[] = []

  const getPlanterMat = (finish: Finish, key: string, bodyMedallion = true) => {
    const existing = materials.get(key)
    if (existing) return existing.material
    const mat = createAtriumMaterial(
      finish,
      'surface',
      finish === 'paving' ? planLighting : undefined,
      undefined,
      finish === 'marble' || finish === 'emperador' ? { medallionOnly: bodyMedallion } : undefined,
    )
    materials.set(key, { finish, material: mat })
    return mat
  }

  const bronzeMat = getPlanterMat('bronze', 'bronze:planter')
  const emperadorMat = getPlanterMat('emperador', 'emperador:planter')
  const limestoneMat = getPlanterMat('limestone', 'limestone:planter')
  const champagneMat = getPlanterMat('champagne', 'champagne:planter')
  const marbleMat = getPlanterMat('marble', 'marble:planter')

  const soilTex = createSoilDataTexture()
  soilTex.anisotropy = anisotropy
  const soilMat = new MeshStandardMaterial({
    map: soilTex,
    color: '#9c8f80',
    roughness: 0.94,
    metalness: 0,
    envMapIntensity: 0.48,
    side: DoubleSide,
  })
  ownedDisposables.add(soilTex)
  ownedDisposables.add(soilMat)

  const styleMap = new Map<PlanterStyle, {
    parts: PlanterGeometryParts
    soilY: number
    placements: PlanterPlacement[]
  }>()

  for (const placement of atriumLandscapingPlacements) {
    let entry = styleMap.get(placement.style)
    if (!entry) {
      const built = buildPlanterGeometries(placement.style)
      Object.values(built.parts).forEach(g => ownedGeos.push(g))
      entry = { parts: built.parts, soilY: built.soilY, placements: [] }
      styleMap.set(placement.style, entry)
    }
    entry.placements.push(placement)
  }

  // Instantiate architectural planters grouped by style and floor level (ground-only shadow casting).
  for (const [style, entry] of styleMap) {
    const mats: [keyof PlanterGeometryParts, MeshStandardMaterial][] = [
      ['bronze', bronzeMat],
      ['emperador', emperadorMat],
      ['body', style === 'arrival-cylinder' ? marbleMat : limestoneMat],
      ['champagne', champagneMat],
      ['marble', marbleMat],
      ['soil', soilMat],
    ]
    const groundPlacements = entry.placements.filter(p => p.level === 0)
    const upperPlacements = entry.placements.filter(p => p.level > 0)

    for (const [groupPlacements, isGround] of [[groundPlacements, true], [upperPlacements, false]] as const) {
      if (groupPlacements.length === 0) continue
      for (const [partName, mat] of mats) {
        const mesh = new InstancedMesh(entry.parts[partName], mat, groupPlacements.length)
        mesh.name = `planter ${style} ${partName} ${isGround ? 'g' : 'u'}`
        mesh.castShadow = isGround && partName !== 'soil'
        mesh.receiveShadow = true
        groupPlacements.forEach((p, idx) => {
          const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), p.yaw)
          mesh.setMatrixAt(idx, new Matrix4().compose(new Vector3(...p.center), q, UNIT_SCALE))
        })
        mesh.computeBoundingSphere()
        ownedInstanced.push(mesh)
        group.add(mesh)
      }
    }
  }

  // Asynchronous botanical GLB load coordinated cleanly with AbortController & safe disposal.
  const controller = new AbortController()
  let disposed = false
  const vegetationGroup = new Group()
  vegetationGroup.name = 'Grand Atrium botanical foliage'
  group.add(vegetationGroup)

  const modelSpecs = [
    { key: 'pachira' as const, file: 'pachira-atrium.glb' },
    { key: 'specimen' as const, file: 'specimen-plant.glb' },
    { key: 'calathea' as const, file: 'calathea-atrium.glb' },
    { key: 'anthurium' as const, file: 'anthurium-atrium.glb' },
    { key: 'variegated' as const, file: 'variegated-plant.glb' },
    { key: 'fern' as const, file: 'fern.glb' },
  ] as const

  type SpeciesKey = typeof modelSpecs[number]['key']
  const baseUrl = `${import.meta.env.BASE_URL}models/vegetation/`
  const loader = new GLTFLoader()
  const depthMaterials = new Map<Material, MeshDepthMaterial>()

  async function loadAllBotanicals() {
    const loaded = new Map<SpeciesKey, Map<string, { geometry: BufferGeometry; material: Material }[]>>()
    const foliageTints = [
      new Color('#ffffff'),
      new Color('#f3f6ec'),
      new Color('#f7f4e8'),
      new Color('#e9eee4'),
    ]

    await Promise.all(
      modelSpecs.map(async ({ key, file }) => {
        try {
          // The connected plaza owns the fern geometry and textures. Only
          // clone its materials, which use different lighting under the roof.
          const shared = key === 'fern' && fern
          let scene: Group | undefined
          if (shared) {
            scene = await shared
            if (!scene || disposed) return
          } else {
            const response = await fetch(baseUrl + file, { signal: controller.signal })
            if (!response.ok) return
            const buffer = await response.arrayBuffer()
            if (disposed || controller.signal.aborted) return
            const gltf = await loader.parseAsync(buffer, baseUrl)
            if (disposed || controller.signal.aborted) {
              gltf.scene.traverse(obj => {
                if (obj instanceof Mesh) {
                  obj.geometry.dispose()
                  const list = Array.isArray(obj.material) ? obj.material : [obj.material]
                  list.forEach(m => m?.dispose())
                }
              })
              return
            }
            scene = gltf.scene
          }
          const matsVisited = new Set<Material>()
          const nodePrimitives = new Map<string, { geometry: BufferGeometry; material: Material }[]>()
          for (const rootNode of scene.children) {
            const list: { geometry: BufferGeometry; material: Material }[] = []
            rootNode.traverse(obj => {
              if (!(obj instanceof Mesh)) return
              if (!shared) ownedGeos.push(obj.geometry)
              const matList = Array.isArray(obj.material) ? obj.material : [obj.material]
              matList.forEach(source => {
                if (!source) return
                const m = shared ? source.clone() : source
                if (!matsVisited.has(m)) {
                  matsVisited.add(m)
                  calibrateBotanicalMaterial(m, key, anisotropy, ownedDisposables, depthMaterials)
                  ownedDisposables.add(m)
                  if (!shared && m instanceof MeshStandardMaterial) {
                    for (const tex of [m.map, m.normalMap, m.roughnessMap, m.aoMap]) {
                      if (tex) ownedDisposables.add(tex)
                    }
                  }
                }
                list.push({ geometry: obj.geometry, material: m })
              })
            })
            if (list.length > 0 && rootNode.name) {
              nodePrimitives.set(rootNode.name, list)
            }
          }
          loaded.set(key, nodePrimitives)
        } catch (err) {
          if (!disposed && !(err instanceof DOMException && err.name === 'AbortError')) {
            console.warn(`[MallVerse] Failed to load botanical asset ${file}:`, err)
          }
        }
      }),
    )

    if (disposed || controller.signal.aborted) return

    const batches = new Map<string, BatchedPrimitive>()
    const addInstance = (
      species: SpeciesKey,
      nodeName: string,
      matrix: Matrix4,
      color: Color,
      castShadow: boolean,
    ) => {
      const prims = loaded.get(species)?.get(nodeName)
      if (!prims) return
      prims.forEach((prim, pi) => {
        const batchKey = `${species}:${nodeName}:${pi}:${castShadow ? 's' : 'n'}`
        let batch = batches.get(batchKey)
        if (!batch) {
          batch = {
            geometry: prim.geometry,
            material: prim.material,
            transforms: [],
            castShadow,
            receiveShadow: true,
            name: `foliage ${species} ${nodeName}`,
          }
          batches.set(batchKey, batch)
        }
        batch.transforms.push({ matrix, color })
      })
    }

    // Populate each planter with natural multi-species botanical compositions seated directly into soil.
    for (const [idx, p] of atriumLandscapingPlacements.entries()) {
      const soilY = styleMap.get(p.style)!.soilY + p.center[1]
      const [px, , pz] = p.center
      const tintA = foliageTints[idx % foliageTints.length]
      const tintB = foliageTints[(idx + 1) % foliageTints.length]

      if (p.style === 'courtyard-octagon') {
        const yaw = p.yaw
        // Braided Money Tree (Pachira): clustered lower braided base + tall natural-scale multi-stem canopy.
        addInstance('pachira', 'pachira_a', makeMatrix(px, soilY, pz, yaw, 1.34, 1.46, 1.34), tintA, true)
        addInstance('pachira', 'pachira_d', makeMatrix(px + Math.cos(yaw) * 0.04, soilY + 0.34, pz - Math.sin(yaw) * 0.04, yaw + 0.45, 1.26, 1.34, 1.26), tintB, true)
        addInstance('pachira', 'pachira_c', makeMatrix(px - Math.cos(yaw) * 0.10, soilY + 0.30, pz + Math.sin(yaw) * 0.10, yaw + 2.45, 1.20, 1.24, 1.20), tintA, true)
        addInstance('pachira', 'pachira_b', makeMatrix(px + Math.sin(yaw) * 0.08, soilY + 0.42, pz + Math.cos(yaw) * 0.08, yaw + 4.15, 1.14), tintB, true)
        // Lush Calathea & restrained fern underplanting filling the inner octagonal bed around the braided collar.
        for (let k = 0; k < 4; k++) {
          const ang = yaw + k * (Math.PI / 2) + 0.35
          const rx = px + Math.cos(ang) * 0.50
          const rz = pz + Math.sin(ang) * 0.50
          addInstance('calathea', k % 2 === 0 ? 'calathea_b' : 'calathea_c', makeMatrix(rx, soilY, rz, ang, 1.04), tintB, false)
        }
        for (let k = 0; k < 3; k++) {
          const ang = yaw + k * ((Math.PI * 2) / 3) + 1.05
          addInstance('fern', k % 2 === 0 ? 'fern_02_d' : 'fern_02_a', makeMatrix(px + Math.cos(ang) * 0.58, soilY, pz + Math.sin(ang) * 0.58, ang, 0.94), tintA, false)
        }
      } else if (p.style === 'arrival-cylinder') {
        addInstance('specimen', 'specimen_plant', makeMatrix(px, soilY, pz, p.yaw, 1.34, 1.40, 1.34), tintA, true)
        for (let k = 0; k < 3; k++) {
          const ang = p.yaw + k * ((Math.PI * 2) / 3) + 0.6
          addInstance('calathea', k % 2 === 0 ? 'calathea_d' : 'calathea_e', makeMatrix(px + Math.cos(ang) * 0.28, soilY, pz + Math.sin(ang) * 0.28, ang, 1.08), tintB, false)
        }
        addInstance('fern', 'fern_02_d', makeMatrix(px - 0.22, soilY, pz + 0.20, p.yaw + 1.4, 0.78), tintA, false)
      } else if (p.style === 'perimeter-trough') {
        const cos = Math.cos(p.yaw)
        const sin = Math.sin(p.yaw)
        const along = (d: number, w = 0): [number, number] => [px + cos * d + sin * w, pz - sin * d + cos * w]
        const [x0, z0] = along(-0.46, 0.05)
        const [x1, z1] = along(0.02, -0.04)
        const [x2, z2] = along(0.46, 0.04)
        const [xf, zf] = along(-0.18, 0.16)
        const s = p.level === 0 ? 1.0 : 1.08
        addInstance('calathea', 'calathea_a', makeMatrix(x0, soilY, z0, p.yaw + 0.3, 0.98 * s), tintA, false)
        addInstance('variegated', 'variegated_plant', makeMatrix(x1, soilY, z1, p.yaw + 0.8, 0.90 * s), tintB, false)
        addInstance('anthurium', 'anthurium_c', makeMatrix(x2, soilY, z2, p.yaw - 0.5, 0.92 * s), tintA, false)
        addInstance('fern', 'fern_02_a', makeMatrix(xf, soilY, zf, p.yaw + 1.1, 0.86), tintB, false)
      } else if (p.style === 'gallery-trough') {
        const cos = Math.cos(p.yaw)
        const sin = Math.sin(p.yaw)
        const along = (d: number, w = 0): [number, number] => [px + cos * d + sin * w, pz - sin * d + cos * w]
        const [x0, z0] = along(-0.56, 0.03)
        const [x1, z1] = along(0.0, -0.02)
        const [x2, z2] = along(0.56, 0.03)
        const s = p.level === 0 ? 1.0 : 1.08
        addInstance('calathea', p.level === 0 ? 'calathea_a' : 'calathea_b', makeMatrix(x0, soilY, z0, p.yaw + 0.4, 1.0 * s), tintA, false)
        addInstance('anthurium', p.level === 0 ? 'anthurium_a' : 'anthurium_b', makeMatrix(x1, soilY, z1, p.yaw + 1.2, 0.84 * s), tintB, p.level === 0)
        addInstance('variegated', 'variegated_plant', makeMatrix(x2, soilY, z2, p.yaw - 0.6, 0.90 * s), tintA, false)
      } else if (p.style === 'balcony-square') {
        addInstance('specimen', 'specimen_plant', makeMatrix(px, soilY, pz, p.yaw + idx * 0.7, 1.04), tintA, false)
        addInstance('calathea', 'calathea_e', makeMatrix(px + 0.24, soilY, pz + 0.22, 0.5, 1.04), tintB, false)
      }
    }

    for (const batch of batches.values()) {
      const inst = new InstancedMesh(batch.geometry, batch.material, batch.transforms.length)
      inst.name = batch.name
      inst.castShadow = batch.castShadow
      inst.receiveShadow = batch.receiveShadow
      const customDepth = depthMaterials.get(batch.material)
      if (batch.castShadow && customDepth) inst.customDepthMaterial = customDepth
      batch.transforms.forEach(({ matrix, color }, i) => {
        inst.setMatrixAt(i, matrix)
        inst.setColorAt(i, color)
      })
      if (inst.instanceColor) inst.instanceColor.needsUpdate = true
      inst.computeBoundingSphere()
      ownedInstanced.push(inst)
      vegetationGroup.add(inst)
    }

    if (!disposed && !controller.signal.aborted) {
      onReady()
    }
  }

  void loadAllBotanicals()

  return {
    group,
    dispose() {
      disposed = true
      controller.abort()
      for (const inst of ownedInstanced) inst.dispose()
      for (const geo of ownedGeos) geo.dispose()
      for (const res of ownedDisposables) res.dispose()
    },
  }
}
