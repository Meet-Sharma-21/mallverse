import {
  BoxGeometry, BufferGeometry, ExtrudeGeometry, Float32BufferAttribute, Group, InstancedMesh,
  Matrix4, Mesh, MeshPhysicalMaterial, MeshStandardMaterial, Quaternion, Shape, Texture, Vector3,
} from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { createDirectoryScreenAtlases } from './directoryContent'
import {
  atriumAdDisplays, atriumDirectoryKiosks, type DirectoryFloorCode,
} from './layout'
import { createAtriumMaterial, type Finish } from './materials'

export type DirectoriesResult = {
  group: Group
  dispose: () => void
}

const UNIT_SCALE = new Vector3(1, 1, 1)

function applyBoxMetricUVs(geo: BufferGeometry, uvScale = 0.65) {
  const nonIdx = geo.index ? geo.toNonIndexed() : geo
  nonIdx.computeVertexNormals()
  const pos = nonIdx.getAttribute('position')
  const norm = nonIdx.getAttribute('normal')
  const uvs = new Float32Array(pos.count * 2)
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i)
    const nx = norm.getX(i), ny = norm.getY(i), nz = norm.getZ(i)
    if (Math.abs(ny) > 0.72) {
      uvs[i * 2] = x / uvScale
      uvs[i * 2 + 1] = z / uvScale
    } else if (Math.abs(nx) >= Math.abs(nz)) {
      uvs[i * 2] = z / uvScale
      uvs[i * 2 + 1] = y / uvScale
    } else {
      uvs[i * 2] = x / uvScale
      uvs[i * 2 + 1] = y / uvScale
    }
  }
  nonIdx.setAttribute('uv', new Float32BufferAttribute(uvs, 2))
  if (nonIdx !== geo) geo.dispose()
  return nonIdx
}

function makeRoundedSlab(w: number, d: number, h: number, r: number, bevel = 0.014) {
  const shape = new Shape()
  const hw = w * 0.5 - r
  const hd = d * 0.5 - r
  shape.moveTo(-hw, -d * 0.5)
  shape.lineTo(hw, -d * 0.5)
  shape.absarc(hw, -hd, r, -Math.PI / 2, 0, false)
  shape.lineTo(w * 0.5, hd)
  shape.absarc(hw, hd, r, 0, Math.PI / 2, false)
  shape.lineTo(-hw, d * 0.5)
  shape.absarc(-hw, hd, r, Math.PI / 2, Math.PI, false)
  shape.lineTo(-w * 0.5, -hd)
  shape.absarc(-hw, -hd, r, Math.PI, Math.PI * 1.5, false)

  const geo = new ExtrudeGeometry(shape, {
    depth: Math.max(0.01, h - bevel * 2),
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 1,
    curveSegments: 5,
  })
  geo.rotateX(-Math.PI / 2)
  geo.translate(0, bevel, 0)
  return applyBoxMetricUVs(geo, 0.7)
}

function makeQuadGeometry(w: number, h: number, u0: number, u1: number) {
  const hw = w * 0.5, hh = h * 0.5
  const pos = new Float32Array([
    -hw, -hh, 0, hw, -hh, 0, hw, hh, 0,
    -hw, -hh, 0, hw, hh, 0, -hw, hh, 0,
  ])
  const uvs = new Float32Array([
    u0, 0, u1, 0, u1, 1,
    u0, 0, u1, 1, u0, 1,
  ])
  const geo = new BufferGeometry()
  geo.setAttribute('position', new Float32BufferAttribute(pos, 3))
  geo.setAttribute('uv', new Float32BufferAttribute(uvs, 2))
  geo.computeVertexNormals()
  return geo
}

function mergeHardwareParts(parts: BufferGeometry[], uvScale = 0.7) {
  const normalized = parts.map(p => {
    if (!p.index) return p
    const non = p.toNonIndexed()
    p.dispose()
    return non
  })
  const merged = mergeGeometries(normalized, false)
  normalized.forEach(p => p.dispose())
  return applyBoxMetricUVs(merged, uvScale)
}

function buildDirectoryHardwareGeos() {
  // Stepped honed marble plinth (0.86 x 0.42 x 0.125 m) resting flush on bronze floor shoe
  const bronzeShoe = makeRoundedSlab(0.80, 0.36, 0.025, 0.04, 0.004)
  const marblePlinth = makeRoundedSlab(0.86, 0.42, 0.125, 0.055, 0.012)
  marblePlinth.translate(0, 0.015, 0)

  // Sculpted champagne neck riser & 6° backward-tilted bezel enclosure head (to Y = 1.82 m)
  const tiltAngle = -0.105 // top leans back slightly (-Z) so screen faces arriving visitors (+Z)
  const tiltQ = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), tiltAngle)
  const tiltMat = new Matrix4().compose(new Vector3(0, 1.07, 0.015), tiltQ, UNIT_SCALE)

  const neckLower = makeRoundedSlab(0.56, 0.20, 0.27, 0.03, 0.008)
  neckLower.translate(0, 0.135, -0.02)

  // Outer bevelled champagne monolith frame (0.80 x 0.088 + 0.012 bevel => z in [-0.056, +0.056])
  const headFrame = makeRoundedSlab(0.80, 0.088, 1.44, 0.032, 0.012)
  headFrame.translate(0, -0.72, 0)
  headFrame.applyMatrix4(tiltMat)

  // Recessed inner dark bronze shadow bezel around glass face + rear acoustic door plate
  const frontRecess = new BoxGeometry(0.72, 1.30, 0.024)
  frontRecess.translate(0, 0, 0.052)
  frontRecess.applyMatrix4(tiltMat)
  const rearDoor = new BoxGeometry(0.62, 1.18, 0.02)
  rearDoor.translate(0, -0.04, -0.058)
  rearDoor.applyMatrix4(tiltMat)

  const champagne = mergeHardwareParts([neckLower, headFrame], 0.7)
  const bronze = mergeHardwareParts([bronzeShoe, frontRecess, rearDoor], 0.7)

  const glass = makeQuadGeometry(0.70, 1.28, 0, 1)
  glass.translate(0, 0, 0.072)
  glass.applyMatrix4(tiltMat)

  return { marble: marblePlinth, champagne, bronze, glass, tiltMat }
}

function buildAdHardwareGeos() {
  // Honed Calacatta marble base plinth & dark bronze floor kick collar
  const bronzeShoe = makeRoundedSlab(1.02, 0.28, 0.025, 0.04, 0.004)
  const marblePlinth = makeRoundedSlab(1.10, 0.34, 0.13, 0.05, 0.012)
  marblePlinth.translate(0, 0.015, 0)

  // Architectural brushed champagne perimeter monolith columns & top cap crown (to Y = 2.35 m)
  const leftPost = new BoxGeometry(0.055, 2.19, 0.155)
  leftPost.translate(-0.502, 1.245, 0)
  const rightPost = new BoxGeometry(0.055, 2.19, 0.155)
  rightPost.translate(0.502, 1.245, 0)
  const topCrown = makeRoundedSlab(1.07, 0.165, 0.08, 0.025, 0.010)
  topCrown.translate(0, 2.275, 0)
  const baseBand = new BoxGeometry(1.06, 0.09, 0.16)
  baseBand.translate(0, 0.19, 0)

  // Inner dark bronze structural chassis framing both glass-fronted screens
  const bodyCore = new BoxGeometry(0.96, 2.04, 0.12)
  bodyCore.translate(0, 1.26, 0)

  const champagne = mergeHardwareParts([leftPost, rightPost, topCrown, baseBand], 0.7)
  const bronze = mergeHardwareParts([bronzeShoe, bodyCore], 0.7)

  const glassFront = makeQuadGeometry(0.94, 1.98, 0, 1)
  glassFront.translate(0, 1.26, 0.068)
  const glassBack = makeQuadGeometry(0.94, 1.98, 0, 1)
  glassBack.rotateY(Math.PI)
  glassBack.translate(0, 1.26, -0.068)
  const glass = mergeGeometries([glassFront, glassBack], false)
  glassFront.dispose(); glassBack.dispose()

  return { marble: marblePlinth, champagne, bronze, glass }
}

/**
 * Builds all 8 Portrait Digital Directory Kiosks and 8 Double-Sided Digital Advertising Displays
 * with InstancedMesh frames/plinths, reflective protective glass, and crisp static CanvasTextures.
 */
export function buildDirectories(
  planLighting: Texture,
  materials: Map<string, { finish: Finish; material: MeshStandardMaterial }>,
  anisotropy: number,
  connectedNexTech = false,
): DirectoriesResult {
  const group = new Group()
  group.name = 'Grand Atrium digital directories and advertising'

  const ownedGeos: BufferGeometry[] = []
  const ownedInstanced: InstancedMesh[] = []
  const ownedMats: MeshStandardMaterial[] = []
  const ownedTexs: Texture[] = []

  const getMat = (finish: Finish, key: string) => {
    const existing = materials.get(key)
    if (existing) return existing.material
    const mat = createAtriumMaterial(
      finish,
      'surface',
      finish === 'paving' ? planLighting : undefined,
      undefined,
      finish === 'marble' ? { medallionOnly: true } : undefined,
    )
    materials.set(key, { finish, material: mat })
    return mat
  }

  const marbleMat = getMat('marble', 'marble:installations')
  const champagneMat = getMat('champagne', 'champagne:installations')
  const bronzeMat = getMat('bronze', 'bronze:installations')

  const screenGlassMat = new MeshPhysicalMaterial({
    color: '#d4e2df',
    opacity: 0.08,
    transparent: true,
    depthWrite: false,
    roughness: 0.025,
    metalness: 0.06,
    clearcoat: 1.0,
    clearcoatRoughness: 0.025,
    ior: 1.54,
    reflectivity: 0.94,
    envMapIntensity: 1.95,
  })
  screenGlassMat.name = 'Kiosk protective tempered glass'
  ownedMats.push(screenGlassMat)

  // 1. Hardware instances for 8 Directory Kiosks (split G vs U for bounded ground-only directional shadow casters)
  const dirHw = buildDirectoryHardwareGeos()
  ownedGeos.push(dirHw.marble, dirHw.champagne, dirHw.bronze, dirHw.glass)

  const addHardwareInstances = (
    prefix: string,
    items: readonly { center: readonly [number, number, number]; yaw: number; level: number }[],
    hw: { marble: BufferGeometry; champagne: BufferGeometry; bronze: BufferGeometry; glass: BufferGeometry },
  ) => {
    for (const [subset, isGround] of [[items.filter(i => i.level === 0), true], [items.filter(i => i.level > 0), false]] as const) {
      if (subset.length === 0) continue
      const suffix = isGround ? 'g' : 'u'
      const layers: [string, BufferGeometry, MeshStandardMaterial, boolean][] = [
        ['marble', hw.marble, marbleMat, isGround],
        ['champagne', hw.champagne, champagneMat, isGround],
        ['bronze', hw.bronze, bronzeMat, isGround],
        ['glass', hw.glass, screenGlassMat, false],
      ]
      for (const [partName, geo, mat, cast] of layers) {
        const inst = new InstancedMesh(geo, mat, subset.length)
        inst.name = `${prefix} ${partName} ${suffix}`
        inst.castShadow = cast
        inst.receiveShadow = partName !== 'glass'
        subset.forEach((p, idx) => {
          const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), p.yaw)
          inst.setMatrixAt(idx, new Matrix4().compose(new Vector3(...p.center), q, UNIT_SCALE))
        })
        inst.computeBoundingSphere()
        ownedInstanced.push(inst)
        group.add(inst)
      }
    }
  }

  addHardwareInstances('directory', atriumDirectoryKiosks, dirHw)

  const adHw = buildAdHardwareGeos()
  ownedGeos.push(adHw.marble, adHw.champagne, adHw.bronze, adHw.glass)
  addHardwareInstances('ad-totem', atriumAdDisplays, adHw)

  // 2. Crisp CanvasTextures: 4 paired Directory Atlases + 4 paired Advertising Atlases
  const { floorAtlases, campaignAtlases } = createDirectoryScreenAtlases(anisotropy, connectedNexTech)

  for (const [floorCode, { texture, slots }] of floorAtlases as Map<DirectoryFloorCode, { texture: Texture; slots: Map<string, 0 | 1> }>) {
    ownedTexs.push(texture)
    const screenMat = new MeshStandardMaterial({
      color: '#ffffff',
      map: texture,
      emissive: '#ffffff',
      emissiveMap: texture,
      emissiveIntensity: 0.72,
      roughness: 0.24,
      metalness: 0.04,
      envMapIntensity: 0.45,
    })
    screenMat.name = `Directory screen ${floorCode}`
    ownedMats.push(screenMat)

    const floorKiosks = atriumDirectoryKiosks.filter(k => k.floorCode === floorCode)
    const mergedParts = floorKiosks.map(k => {
      const slot = slots.get(k.id) ?? 0
      const quad = makeQuadGeometry(0.68, 1.24, slot * 0.5, slot * 0.5 + 0.5)
      quad.translate(0, 0, 0.068)
      quad.applyMatrix4(dirHw.tiltMat)
      const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), k.yaw)
      quad.applyMatrix4(new Matrix4().compose(new Vector3(...k.center), q, UNIT_SCALE))
      return quad
    })
    const mergedGeo = mergeGeometries(mergedParts, false)
    mergedParts.forEach(p => p.dispose())
    ownedGeos.push(mergedGeo)

    const mesh = new Mesh(mergedGeo, screenMat)
    mesh.name = `Directory screens ${floorCode}`
    group.add(mesh)
  }

  const advertising = new Group()
  advertising.name = 'Campaign screens'
  group.add(advertising)
  for (const [idx, { texture, pair }] of campaignAtlases.entries()) {
    ownedTexs.push(texture)
    const adMat = new MeshStandardMaterial({
      color: '#ffffff',
      map: texture,
      emissive: '#ffffff',
      emissiveMap: texture,
      emissiveIntensity: 0.74,
      roughness: 0.22,
      metalness: 0.04,
      envMapIntensity: 0.45,
    })
    adMat.name = `Ad totem screen atlas ${idx + 1}`
    ownedMats.push(adMat)

    const parts: BufferGeometry[] = []
    for (const ad of atriumAdDisplays) {
      const slot = pair[0] === ad.campaignId ? 0 : pair[1] === ad.campaignId ? 1 : -1
      if (slot < 0) continue
      const u0 = slot * 0.5, u1 = u0 + 0.5
      const qWorld = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), ad.yaw)
      const worldMat = new Matrix4().compose(new Vector3(...ad.center), qWorld, UNIT_SCALE)

      const front = makeQuadGeometry(0.92, 1.94, u0, u1)
      front.translate(0, 1.26, 0.062)
      front.applyMatrix4(worldMat)
      const back = makeQuadGeometry(0.92, 1.94, u0, u1)
      back.rotateY(Math.PI)
      back.translate(0, 1.26, -0.062)
      back.applyMatrix4(worldMat)
      parts.push(front, back)
    }
    if (parts.length > 0) {
      const mergedGeo = mergeGeometries(parts, false)
      parts.forEach(p => p.dispose())
      ownedGeos.push(mergedGeo)
      const mesh = new Mesh(mergedGeo, adMat)
      mesh.name = `Advertising display screens ${idx + 1}`
      advertising.add(mesh)
    }
  }

  return {
    group,
    dispose() {
      for (const inst of ownedInstanced) inst.dispose()
      for (const g of ownedGeos) g.dispose()
      for (const m of ownedMats) m.dispose()
      for (const t of ownedTexs) t.dispose()
    },
  }
}
