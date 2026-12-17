import {
  BufferGeometry, CylinderGeometry, Group, InstancedMesh, LatheGeometry, Matrix4,
  Mesh, MeshPhysicalMaterial, MeshStandardMaterial, OctahedronGeometry, Quaternion, Vector2, Vector3,
} from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { atriumChandelierBounds, atriumLayout } from './layout'
import type { Finish } from './materials'
import { createAtriumMaterial } from './materials'

export type ChandelierResult = {
  group: Group
  dispose: () => void
}

function applyCircularMetricUVs(geo: BufferGeometry, repeatScale = 0.85) {
  const nonIdx = geo.index ? geo.toNonIndexed() : geo
  nonIdx.computeVertexNormals()
  const pos = nonIdx.getAttribute('position')
  const norm = nonIdx.getAttribute('normal')
  const uv = nonIdx.getAttribute('uv')
  if (uv) {
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i)
      const angle = Math.atan2(z, x)
      const r = Math.hypot(x, z)
      if (Math.abs(norm.getY(i)) > 0.65) {
        uv.setXY(i, (angle * Math.max(0.4, r)) / repeatScale, r / repeatScale)
      } else {
        uv.setXY(i, (angle * Math.max(0.4, r)) / repeatScale, y / repeatScale)
      }
    }
    uv.needsUpdate = true
  }
  if (nonIdx !== geo) geo.dispose()
  return nonIdx
}

/**
 * Builds the stationary four-ring sculptural chandelier suspended from actual structural skylight
 * ribs above the central 8.2 m fountain, without expensive real-time point light arrays.
 */
export function buildChandelier(
  materials: Map<string, { finish: Finish; material: MeshStandardMaterial }>,
): ChandelierResult {
  const group = new Group()
  group.name = 'Grand Atrium signature chandelier'

  const ownedGeos: BufferGeometry[] = []
  const ownedInstanced: InstancedMesh[] = []
  const ownedMats: MeshStandardMaterial[] = []

  const getMat = (finish: Finish, key: string) => {
    const existing = materials.get(key)
    if (existing) return existing.material
    const mat = createAtriumMaterial(finish, 'surface')
    materials.set(key, { finish, material: mat })
    return mat
  }

  const champagneMat = getMat('champagne', 'champagne:chandelier')
  const bronzeMat = getMat('bronze', 'bronze:chandelier')

  // Warm-white architectural luminaire diffuser (balanced glow without clipping or bloom)
  const diffuserMat = new MeshStandardMaterial({
    color: '#fff3df',
    emissive: '#ffdca8',
    emissiveIntensity: 1.05,
    roughness: 0.42,
    metalness: 0.04,
    envMapIntensity: 0.75,
  })
  diffuserMat.name = 'Chandelier warm acrylic diffuser'
  ownedMats.push(diffuserMat)

  // Clear-coated frosted crystal pendant material reflecting daylight & fountain sparkle
  const crystalMat = new MeshPhysicalMaterial({
    color: '#f7efe3',
    emissive: '#ffd59c',
    emissiveIntensity: 0.48,
    roughness: 0.05,
    metalness: 0.08,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    ior: 1.54,
    reflectivity: 0.94,
    envMapIntensity: 1.80,
    transparent: true,
    opacity: 0.78,
  })
  crystalMat.name = 'Chandelier frosted crystal prism'
  ownedMats.push(crystalMat)

  const champParts: BufferGeometry[] = []
  const bronzeParts: BufferGeometry[] = []
  const diffuserParts: BufferGeometry[] = []

  const { skylight } = atriumLayout
  const skylightRx = skylight.x[1]
  const skylightRz = skylight.z[1]

  // Exact structural rib point helper matching addSkylight radial champagne ribs in architecture.ts
  const skylightRibPoint = (ribAngle: number, t: number): Vector3 => {
    const y = skylight.crest - (skylight.crest - skylight.eave) * t * t - 0.19
    return new Vector3(skylightRx * t * Math.cos(ribAngle), y, skylightRz * t * Math.sin(ribAngle))
  }

  // 1. Skylight Central Hub Medallion & Structural Rib Anchor Collars (Y = 27.45..27.83 m)
  const canopyBase = new LatheGeometry([
    new Vector2(0.001, 27.82),
    new Vector2(0.68, 27.80),
    new Vector2(0.76, 27.70),
    new Vector2(0.70, 27.62),
    new Vector2(0.45, 27.62),
    new Vector2(0.32, 27.54),
    new Vector2(0.001, 27.54),
  ], 32)
  champParts.push(canopyBase)

  const canopyBronze = new LatheGeometry([
    new Vector2(0.70, 27.64),
    new Vector2(0.80, 27.65),
    new Vector2(0.80, 27.70),
    new Vector2(0.70, 27.70),
  ], 32)
  bronzeParts.push(canopyBronze)

  // 4 stepped asymmetric rings descending cleanly from skylight down to Y = 15.8 m
  const rings = [
    { r: atriumChandelierBounds.ringRadii[0], y: atriumChandelierBounds.ringElevations[0], h: 0.175, w: 0.095, rx: 0.042, rz: -0.028, tAnchor: 0.228, phase: 0.04 },
    { r: atriumChandelierBounds.ringRadii[1], y: atriumChandelierBounds.ringElevations[1], h: 0.150, w: 0.085, rx: -0.052, rz: 0.038, tAnchor: 0.172, phase: 0.18 },
    { r: atriumChandelierBounds.ringRadii[2], y: atriumChandelierBounds.ringElevations[2], h: 0.130, w: 0.075, rx: 0.045, rz: 0.044, tAnchor: 0.120, phase: 0.31 },
    { r: atriumChandelierBounds.ringRadii[3], y: atriumChandelierBounds.ringElevations[3], h: 0.115, w: 0.068, rx: -0.034, rz: -0.038, tAnchor: 0.072, phase: 0.46 },
  ] as const

  const cableTransforms: Matrix4[] = []
  const collarTransforms: Matrix4[] = []
  const pendantTransforms: Matrix4[] = []
  const pendantCapTransforms: Matrix4[] = []
  const upVec = new Vector3(0, 1, 0)

  for (const ring of rings) {
    const { r, y, h, w, rx, rz, tAnchor, phase } = ring
    const halfH = h * 0.5
    const rOut = r + w * 0.45
    const rIn = r - w * 0.55

    // Transform helper placing ring components in world space at exact canted attitude
    const ringQuat = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), rx)
      .multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), rz))
    const ringMat = new Matrix4().compose(new Vector3(0, y, 0), ringQuat, new Vector3(1, 1, 1))

    // Chamfered architectural outer C-channel champagne housing (outer face + top/bottom bevel rims)
    const housingGeo = new LatheGeometry([
      new Vector2(rIn + 0.012, -halfH),
      new Vector2(rOut - 0.012, -halfH),
      new Vector2(rOut, -halfH + 0.018),
      new Vector2(rOut, halfH - 0.018),
      new Vector2(rOut - 0.012, halfH),
      new Vector2(rIn + 0.012, halfH),
      new Vector2(rIn + 0.004, halfH - 0.015),
      new Vector2(rIn + 0.022, halfH - 0.024),
      new Vector2(rIn + 0.022, -halfH + 0.024),
      new Vector2(rIn + 0.004, -halfH + 0.015),
      new Vector2(rIn + 0.012, -halfH),
    ], 56)
    housingGeo.applyMatrix4(ringMat)
    champParts.push(housingGeo)

    // Thin dark bronze mid-reveal ring bisecting outer metal profile for jewel-box detail
    const trimBandGeo = new LatheGeometry([
      new Vector2(rOut - 0.002, -0.010),
      new Vector2(rOut + 0.005, -0.008),
      new Vector2(rOut + 0.005, 0.008),
      new Vector2(rOut - 0.002, 0.010),
    ], 56)
    trimBandGeo.applyMatrix4(ringMat)
    bronzeParts.push(trimBandGeo)

    // Integrated glowing warm-white acrylic diffuser lens recessed along inner ring & underside
    const lensGeo = new LatheGeometry([
      new Vector2(rIn + 0.020, -halfH + 0.022),
      new Vector2(rIn + 0.020, halfH - 0.022),
      new Vector2(rIn, halfH - 0.026),
      new Vector2(rIn - 0.006, 0),
      new Vector2(rIn, -halfH + 0.026),
      new Vector2(rIn + 0.014, -halfH - 0.004),
      new Vector2(rOut - 0.022, -halfH - 0.004),
      new Vector2(rOut - 0.022, -halfH + 0.012),
      new Vector2(rIn + 0.020, -halfH + 0.022),
    ], 48)
    lensGeo.applyMatrix4(ringMat)
    diffuserParts.push(lensGeo)

    // 8 machined upper cable lugs + taut suspension cables anchored into 8 structural skylight ribs (0°, 45°, ...)
    for (let k = 0; k < 8; k++) {
      const ribAngle = (k * Math.PI) / 4
      const lugAngle = ribAngle + phase
      const lugLocal = new Vector3(r * Math.cos(lugAngle), halfH + 0.014, r * Math.sin(lugAngle))
      const lugWorld = lugLocal.clone().applyMatrix4(ringMat)
      const anchorWorld = skylightRibPoint(ribAngle, tAnchor)

      // Lug turret sitting cleanly on top of ring housing
      const lugGeo = new CylinderGeometry(0.018, 0.024, 0.036, 8)
      lugGeo.applyMatrix4(new Matrix4().compose(lugWorld, ringQuat, new Vector3(1, 1, 1)))
      bronzeParts.push(lugGeo)

      // Structural skylight clamp collar wrapping the actual skylight rib
      const collarMat = new Matrix4().compose(
        anchorWorld,
        new Quaternion().setFromAxisAngle(upVec, -ribAngle),
        new Vector3(1, 1, 1),
      )
      collarTransforms.push(collarMat)

      // Taut suspension cable linking anchor collar down to machined lug turret
      const vec = lugWorld.clone().sub(anchorWorld)
      const dist = vec.length()
      const mid = anchorWorld.clone().addScaledVector(vec, 0.5)
      const q = new Quaternion().setFromUnitVectors(upVec, vec.clone().normalize())
      cableTransforms.push(new Matrix4().compose(mid, q, new Vector3(1, dist, 1)))
    }
  }

  // Lower-tier delicate suspended faceted crystal light prisms on Rings 2, 3, and 4 + central finial
  const dropSpecs = [
    { ringIdx: 1, count: 16, dropLen: 0.36, dropScale: 1.0 },
    { ringIdx: 2, count: 14, dropLen: 0.44, dropScale: 1.15 },
    { ringIdx: 3, count: 10, dropLen: 0.52, dropScale: 1.25 },
  ]
  for (const { ringIdx, count, dropLen, dropScale } of dropSpecs) {
    const ring = rings[ringIdx]
    const ringQuat = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), ring.rx)
      .multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), ring.rz))
    const ringMat = new Matrix4().compose(new Vector3(0, ring.y, 0), ringQuat, new Vector3(1, 1, 1))
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + ringIdx * 0.21
      const topWorld = new Vector3(ring.r * Math.cos(a), -ring.h * 0.5, ring.r * Math.sin(a)).applyMatrix4(ringMat)
      const prismPos = new Vector3(topWorld.x, topWorld.y - dropLen * 0.65, topWorld.z)
      pendantTransforms.push(new Matrix4().compose(
        prismPos,
        new Quaternion().setFromAxisAngle(upVec, a),
        new Vector3(0.036 * dropScale, 0.145 * dropScale, 0.036 * dropScale),
      ))
      pendantCapTransforms.push(new Matrix4().compose(
        new Vector3(topWorld.x, topWorld.y - dropLen * 0.32, topWorld.z),
        new Quaternion(),
        new Vector3(1, dropLen * 0.65, 1),
      ))
    }
  }

  // Central suspended architectural crystal finial hanging symmetrically beneath crown hub to Y = 14.90 m
  const finialStem = new CylinderGeometry(0.008, 0.008, 12.2, 8)
  finialStem.translate(0, 21.55, 0)
  bronzeParts.push(finialStem)
  pendantTransforms.push(new Matrix4().compose(
    new Vector3(0, 15.20, 0),
    new Quaternion(),
    new Vector3(0.11, 0.42, 0.11),
  ))

  const mergedChamp = applyCircularMetricUVs(mergeGeometries(champParts, false), 0.9)
  champParts.forEach(p => p.dispose())
  const champMesh = new Mesh(mergedChamp, champagneMat)
  champMesh.name = 'Chandelier champagne metalwork'
  ownedGeos.push(mergedChamp)
  group.add(champMesh)

  const mergedBronze = applyCircularMetricUVs(mergeGeometries(bronzeParts, false), 0.7)
  bronzeParts.forEach(p => p.dispose())
  const bronzeMesh = new Mesh(mergedBronze, bronzeMat)
  bronzeMesh.name = 'Chandelier bronze detailing'
  ownedGeos.push(mergedBronze)
  group.add(bronzeMesh)

  const mergedDiff = mergeGeometries(diffuserParts, false)
  diffuserParts.forEach(p => p.dispose())
  const diffMesh = new Mesh(mergedDiff, diffuserMat)
  diffMesh.name = 'Chandelier luminous diffusers'
  ownedGeos.push(mergedDiff)
  group.add(diffMesh)

  const cableGeo = new CylinderGeometry(0.009, 0.009, 1, 6)
  ownedGeos.push(cableGeo)
  const cableInst = new InstancedMesh(cableGeo, bronzeMat, cableTransforms.length)
  cableTransforms.forEach((m, i) => cableInst.setMatrixAt(i, m))
  cableInst.computeBoundingSphere()
  cableInst.name = 'Chandelier suspension cables'
  ownedInstanced.push(cableInst)
  group.add(cableInst)

  const collarGeo = new CylinderGeometry(0.105, 0.105, 0.18, 8)
  collarGeo.rotateZ(Math.PI / 2)
  ownedGeos.push(collarGeo)
  const collarInst = new InstancedMesh(collarGeo, bronzeMat, collarTransforms.length)
  collarTransforms.forEach((m, i) => collarInst.setMatrixAt(i, m))
  collarInst.computeBoundingSphere()
  collarInst.name = 'Chandelier skylight rib anchors'
  ownedInstanced.push(collarInst)
  group.add(collarInst)

  const prismGeo = new OctahedronGeometry(1, 0)
  ownedGeos.push(prismGeo)
  const prismInst = new InstancedMesh(prismGeo, crystalMat, pendantTransforms.length)
  pendantTransforms.forEach((m, i) => prismInst.setMatrixAt(i, m))
  prismInst.computeBoundingSphere()
  prismInst.name = 'Chandelier frosted crystal drops'
  ownedInstanced.push(prismInst)
  group.add(prismInst)

  const capRodGeo = new CylinderGeometry(0.004, 0.004, 1, 6)
  ownedGeos.push(capRodGeo)
  const capRodInst = new InstancedMesh(capRodGeo, champagneMat, pendantCapTransforms.length)
  pendantCapTransforms.forEach((m, i) => capRodInst.setMatrixAt(i, m))
  capRodInst.computeBoundingSphere()
  capRodInst.name = 'Chandelier crystal suspension stems'
  ownedInstanced.push(capRodInst)
  group.add(capRodInst)

  return {
    group,
    dispose() {
      for (const inst of ownedInstanced) inst.dispose()
      for (const g of ownedGeos) g.dispose()
      for (const m of ownedMats) m.dispose()
    },
  }
}
