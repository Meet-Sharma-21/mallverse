import {
  BufferGeometry, CatmullRomCurve3, CylinderGeometry, Float32BufferAttribute, Group,
  InstancedMesh, LatheGeometry, LinearFilter, LinearMipmapLinearFilter, Matrix4,
  MeshPhysicalMaterial, MeshStandardMaterial, NoColorSpace, Quaternion, RepeatWrapping,
  SRGBColorSpace, Texture, TubeGeometry, Vector2, Vector3, type Material,
} from 'three'
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js'
import { atriumFurniturePlacements, type FurniturePlacement, type FurnitureStyle } from './layout'
import { createAtriumMaterial, type Finish } from './materials'

export type FurnitureResult = {
  group: Group
  dispose: () => void
}

type PartFinish = 'fabric' | 'leather' | 'walnut' | 'champagne' | 'bronze' | 'marble' | 'emperador'

type FurnitureGeometrySet = Partial<Record<PartFinish, BufferGeometry>>

const UNIT_SCALE = new Vector3(1, 1, 1)

function applyMetricBoxUVs(geo: BufferGeometry, uvScale = 0.45) {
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
    } else {
      const len = Math.hypot(nx, nz) || 1
      const tx = -nz / len, tz = nx / len
      uvs[i * 2] = (x * tx + z * tz) / uvScale
      uvs[i * 2 + 1] = y / uvScale
    }
  }
  nonIdx.setAttribute('uv', new Float32BufferAttribute(uvs, 2))
  if (nonIdx !== geo) geo.dispose()
  return mergeVertices(nonIdx, 1e-4)
}

function makeTableLathe(points: readonly [number, number][], segments: number, uvScale = 1) {
  const geo = new LatheGeometry(points.map(([r, y]) => new Vector2(r, y)), segments)
  geo.computeVertexNormals()
  const pos = geo.getAttribute('position')
  const norm = geo.getAttribute('normal')
  const uv = geo.getAttribute('uv')
  const vDist = [0]
  let rSum = 0
  for (let i = 0; i < points.length; i++) {
    rSum += points[i][0]
    if (i > 0) {
      vDist.push(vDist[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]))
    }
  }
  const rAvg = Math.max(0.14, rSum / points.length)
  const turns = Math.max(1, Math.round((Math.PI * 2 * rAvg) / uvScale))
  const stride = points.length
  for (let s = 0; s <= segments; s++) {
    const frac = s / segments
    for (let p = 0; p < stride; p++) {
      const idx = s * stride + p
      if (idx < pos.count) {
        if (Math.abs(norm.getY(idx)) > 0.55) {
          uv.setXY(idx, pos.getX(idx) / uvScale + 0.5, pos.getZ(idx) / uvScale + 0.5)
        } else {
          uv.setXY(idx, frac * turns, vDist[p] / uvScale)
        }
      }
    }
  }
  for (let p = 0; p < stride; p++) {
    const i0 = p, i1 = segments * stride + p
    if (i1 < norm.count) {
      const nx = norm.getX(i0) + norm.getX(i1)
      const ny = norm.getY(i0) + norm.getY(i1)
      const nz = norm.getZ(i0) + norm.getZ(i1)
      const len = Math.hypot(nx, ny, nz) || 1
      norm.setXYZ(i0, nx / len, ny / len, nz / len)
      norm.setXYZ(i1, nx / len, ny / len, nz / len)
    }
  }
  norm.needsUpdate = true
  uv.needsUpdate = true
  return geo
}

// Smooth radial arc lofted surface: generates curved sofa & chair shells, cushions, and capped ends
// with continuous circumferential UV grain along U and smooth seam/crown sculpting.
function buildLoftedSurface(opts: {
  uSteps: number
  vSteps: number
  uScale?: number
  vScale?: number
  capEnds?: boolean
  sample: (u: number, v: number) => {
    x: number
    y: number
    z: number
    uTex: number
    vTex: number
  }
}): BufferGeometry {
  const { uSteps, vSteps, uScale = 0.42, vScale = 0.42, capEnds = true, sample } = opts
  const positions: number[] = []
  const uvs: number[] = []
  const indices: number[] = []

  const ringCols = vSteps + 1
  for (let iu = 0; iu <= uSteps; iu++) {
    const u = iu / uSteps
    for (let iv = 0; iv <= vSteps; iv++) {
      const v = iv / vSteps
      const pt = sample(u, v)
      positions.push(pt.x, pt.y, pt.z)
      uvs.push(pt.uTex / uScale, pt.vTex / vScale)
    }
  }

  for (let iu = 0; iu < uSteps; iu++) {
    for (let iv = 0; iv < vSteps; iv++) {
      const a = iu * ringCols + iv
      const b = (iu + 1) * ringCols + iv
      const c = (iu + 1) * ringCols + (iv + 1)
      const d = iu * ringCols + (iv + 1)
      indices.push(a, b, d, b, c, d)
    }
  }

  if (capEnds) {
    for (const iu of [0, uSteps]) {
      const base = iu * ringCols
      let cx = 0, cy = 0, cz = 0, cu = 0, cv = 0
      for (let iv = 0; iv < vSteps; iv++) {
        const idx = base + iv
        cx += positions[idx * 3]
        cy += positions[idx * 3 + 1]
        cz += positions[idx * 3 + 2]
        cu += uvs[idx * 2]
        cv += uvs[idx * 2 + 1]
      }
      const centerIdx = positions.length / 3
      const adjBase = (iu === 0 ? ringCols : (uSteps - 1) * ringCols)
      let nx = 0, ny = 0, nz = 0
      for (let iv = 0; iv < vSteps; iv++) {
        const iB = base + iv, iA = adjBase + iv
        nx += positions[iB * 3] - positions[iA * 3]
        ny += positions[iB * 3 + 1] - positions[iA * 3 + 1]
        nz += positions[iB * 3 + 2] - positions[iA * 3 + 2]
      }
      const nLen = Math.hypot(nx, ny, nz) || 1
      const bulge = 0.012
      positions.push(cx / vSteps + (nx / nLen) * bulge, cy / vSteps + (ny / nLen) * bulge, cz / vSteps + (nz / nLen) * bulge)
      uvs.push(cu / vSteps, cv / vSteps)
      for (let iv = 0; iv < vSteps; iv++) {
        const i0 = base + iv
        const i1 = base + iv + 1
        if (iu === 0) indices.push(centerIdx, i0, i1)
        else indices.push(centerIdx, i1, i0)
      }
    }
  }

  const geo = new BufferGeometry()
  geo.setAttribute('position', new Float32BufferAttribute(positions, 3))
  geo.setAttribute('uv', new Float32BufferAttribute(uvs, 2))
  geo.setIndex(indices)
  geo.computeVertexNormals()
  return geo
}

function buildPillowGrid(
  width: number,
  depth: number,
  thickness: number,
  bays: number,
  uvScale = 0.42,
  segX = Math.max(12, bays * 6),
  segZ = 9,
): BufferGeometry {
  const vSteps = segZ * 2 // Full top+bottom closed cushion cross-section around Z
  return buildLoftedSurface({
    uSteps: segX,
    vSteps,
    uScale: uvScale,
    vScale: uvScale,
    capEnds: true,
    sample: (u, v) => {
      const x = (u - 0.5) * width
      const edgeX = Math.min(1, Math.sin(u * Math.PI) / 0.12)
      const xRound = 0.42 + 0.58 * Math.pow(Math.max(0, edgeX), 0.45)

      const loop = v * Math.PI * 2
      const zFrac = Math.cos(loop)
      const ySign = Math.sin(loop)
      const zTaper = 0.88 + 0.12 * Math.pow(Math.max(0.05, edgeX), 0.35)
      const z = zFrac * (depth * 0.5) * zTaper

      const zEdge = Math.sqrt(Math.max(0.08, 1 - zFrac * zFrac * 0.86))
      const crown = ySign > 0
        ? (0.52 + 0.48 * zEdge) * xRound
        : (0.42 + 0.58 * zEdge) * xRound

      let seamDip = 0
      if (bays > 1 && ySign > 0) {
        for (let b = 1; b < bays; b++) {
          const d = Math.abs(u - b / bays) * bays
          seamDip += 0.14 * Math.exp(-d * d * 28)
        }
      }
      const bayBelly = ySign > 0 && bays > 1 ? 0.08 * Math.sin(u * Math.PI * bays) : 0
      const halfT = thickness * 0.5
      const y = ySign > 0
        ? ySign * halfT * (crown * (1 - seamDip) + bayBelly)
        : ySign * halfT * (crown * 0.72)

      return { x, y, z, uTex: x, vTex: z + ySign * 0.06 }
    },
  })
}

function buildCurvedSofaGeometries(): FurnitureGeometrySet {
  const R = 12.25
  const arcHalf = 0.122 // ~2.98 m chord width centered around fountain
  const toArc = (theta: number, dRadial: number): [number, number] => {
    const r = R - dRadial // +dRadial moves inward toward (0, 0) fountain center
    return [r * Math.sin(theta), R - r * Math.cos(theta)]
  }

  // 1. Curved deep bench seat cushion (Y = 0.20..0.44 m, bullnose front edge, 3-bay French seam)
  const seatGeo = buildLoftedSurface({
    uSteps: 22,
    vSteps: 16,
    uScale: 0.36,
    vScale: 0.36,
    sample: (u, v) => {
      const theta = (u - 0.5) * 2 * arcHalf
      const endRound = Math.pow(Math.max(0.08, Math.min(1, Math.sin(u * Math.PI) / 0.09)), 0.45)
      const loop = v * Math.PI * 2
      const cosL = Math.cos(loop)
      const sinL = Math.sin(loop)
      const d = -0.02 + cosL * 0.41 * (0.93 + 0.07 * endRound)
      const zCurve = Math.sqrt(Math.max(0.08, 1 - cosL * cosL * 0.85))
      const seam = sinL > 0 ? 0.10 * (Math.exp(-Math.pow((u - 1 / 3) * 14, 2)) + Math.exp(-Math.pow((u - 2 / 3) * 14, 2))) : 0
      const tilt = cosL * 0.012 // Slight comfortable ergonomic slope from 0.445 front to 0.42 rear
      const hProfile = sinL > 0 ? (0.115 * zCurve * endRound * (1 - seam) + 0.015) : 0.105 * zCurve * endRound
      const y = 0.315 + sinL * hProfile + tilt
      const [x, z] = toArc(theta, d)
      return { x, y, z, uTex: theta * R, vTex: d + sinL * 0.08 }
    },
  })

  // 2. Curved upholstered backrest wrapping seamlessly into flared wrap arms
  const backGeo = buildLoftedSurface({
    uSteps: 22,
    vSteps: 14,
    uScale: 0.36,
    vScale: 0.36,
    sample: (u, v) => {
      const theta = (u - 0.5) * 2 * arcHalf
      const endDrop = Math.pow(Math.max(0.15, Math.min(1, Math.sin(u * Math.PI) / 0.14)), 0.5)
      const wrapForward = Math.pow(Math.max(0, (Math.abs(u - 0.5) - 0.34) / 0.16), 1.4) * 0.34
      const loop = v * Math.PI * 2
      const cosL = Math.cos(loop)
      const sinL = Math.sin(loop)
      const centerD = -0.29 + wrapForward - sinL * 0.032 // Subtle recline lean
      const d = centerD + cosL * 0.105
      const crownY = 0.565 + 0.06 * endDrop
      const halfH = 0.165 + 0.04 * endDrop
      const seam = cosL > 0 ? 0.07 * (Math.exp(-Math.pow((u - 1 / 3) * 14, 2)) + Math.exp(-Math.pow((u - 2 / 3) * 14, 2))) : 0
      const y = crownY + sinL * halfH * (1 - seam)
      const [x, z] = toArc(theta, d)
      return { x, y, z, uTex: theta * R, vTex: y }
    },
  })

  // 3. Subtle perimeter piped welt seam around backrest crown & seat bullnose front
  const backWeltPts: Vector3[] = []
  const seatWeltPts: Vector3[] = []
  for (let i = 0; i <= 20; i++) {
    const u = i / 20
    const theta = (u - 0.5) * 2 * arcHalf * 0.94
    const wrapForward = Math.pow(Math.max(0, (Math.abs(u - 0.5) - 0.34) / 0.16), 1.4) * 0.34
    const endDrop = Math.pow(Math.max(0.15, Math.min(1, Math.sin(u * Math.PI) / 0.14)), 0.5)
    const [bx, bz] = toArc(theta, -0.318 + wrapForward)
    backWeltPts.push(new Vector3(bx, 0.722 + 0.10 * endDrop, bz))
    const endRound = Math.pow(Math.max(0.08, Math.min(1, Math.sin(u * Math.PI) / 0.09)), 0.45)
    const [sx, sz] = toArc(theta, -0.02 + 0.382 * (0.93 + 0.07 * endRound))
    seatWeltPts.push(new Vector3(sx, 0.358, sz))
  }
  const backWelt = new TubeGeometry(new CatmullRomCurve3(backWeltPts), 18, 0.008, 5, false)
  const seatWelt = new TubeGeometry(new CatmullRomCurve3(seatWeltPts), 18, 0.008, 5, false)
  const fabricGeo = mergeGeometries([seatGeo, backGeo, backWelt, seatWelt], false)
  seatGeo.dispose(); backGeo.dispose(); backWelt.dispose(); seatWelt.dispose()

  // 4. Sculpted Cognac Leather accent lumbar bolsters at both inner curved corners
  const bolsterRaw = buildPillowGrid(0.52, 0.16, 0.28, 1, 0.40, 12, 6)
  const bL = bolsterRaw.clone()
  bL.rotateZ(-0.12); bL.rotateX(0.32); bL.rotateY(0.26)
  const [lx, lz] = toArc(-0.088, -0.05)
  bL.translate(lx, 0.50, lz)
  const bR = bolsterRaw.clone()
  bR.rotateZ(0.12); bR.rotateX(0.32); bR.rotateY(-0.26)
  const [rx, rz] = toArc(0.088, -0.05)
  bR.translate(rx, 0.50, rz)
  bolsterRaw.dispose()
  const leatherGeo = mergeGeometries([bL, bR], false)
  bL.dispose(); bR.dispose()

  // 5. Curved Walnut outer cradle shell (Wood067 horizontal circumferential grain!)
  const walnutGeo = buildLoftedSurface({
    uSteps: 22,
    vSteps: 10,
    uScale: 0.42,
    vScale: 0.42,
    sample: (u, v) => {
      const theta = (u - 0.5) * 2 * (arcHalf + 0.004)
      const endDrop = Math.pow(Math.max(0.18, Math.min(1, Math.sin(u * Math.PI) / 0.14)), 0.55)
      const wrapForward = Math.pow(Math.max(0, (Math.abs(u - 0.5) - 0.34) / 0.16), 1.4) * 0.35
      const loop = v * Math.PI * 2
      const cosL = Math.cos(loop)
      const sinL = Math.sin(loop)
      const d = -0.405 + wrapForward + cosL * 0.042
      const baseH = 0.44 + 0.05 * endDrop
      const halfH = 0.23 + 0.03 * endDrop
      const y = baseH + sinL * halfH
      const [x, z] = toArc(theta, d)
      return { x, y, z, uTex: theta * R, vTex: y }
    },
  })

  // 6. Champagne brushed base plinth beam + 6 tapered cylindrical lathe legs
  const apronGeo = buildLoftedSurface({
    uSteps: 20,
    vSteps: 8,
    uScale: 0.5,
    vScale: 0.5,
    sample: (u, v) => {
      const theta = (u - 0.5) * 2 * (arcHalf * 0.98)
      const loop = v * Math.PI * 2
      const d = -0.03 + Math.cos(loop) * 0.36
      const y = 0.175 + Math.sin(loop) * 0.026
      const [x, z] = toArc(theta, d)
      return { x, y, z, uTex: theta * R, vTex: y }
    },
  })
  const legLathe = new LatheGeometry([
    new Vector2(0.012, 0.014), new Vector2(0.016, 0.06), new Vector2(0.023, 0.16),
  ], 9)
  const glideLathe = new CylinderGeometry(0.015, 0.016, 0.015, 8)
  glideLathe.translate(0, 0.0075, 0)
  const legParts: BufferGeometry[] = [apronGeo]
  const glideParts: BufferGeometry[] = []
  for (const frac of [-0.88, 0, 0.88]) {
    for (const dPos of [-0.30, 0.24]) {
      const [px, pz] = toArc(frac * arcHalf, dPos)
      const l = legLathe.clone(); l.translate(px, 0, pz); legParts.push(l)
      const g = glideLathe.clone(); g.translate(px, 0, pz); glideParts.push(g)
    }
  }
  legLathe.dispose(); glideLathe.dispose()
  const champagneGeo = applyMetricBoxUVs(mergeGeometries(legParts, false), 0.8)
  legParts.forEach(p => p.dispose())
  const bronzeGeo = applyMetricBoxUVs(mergeGeometries(glideParts, false), 0.8)
  glideParts.forEach(p => p.dispose())

  return {
    fabric: fabricGeo,
    leather: leatherGeo,
    walnut: walnutGeo,
    champagne: champagneGeo,
    bronze: bronzeGeo,
  }
}

function buildDesignerBenchGeometries(): FurnitureGeometrySet {
  // 1. 3-bay saddled Cognac leather cushion (2.08 x 0.60 x 0.12 m, Y = 0.34..0.455)
  const cushion = buildPillowGrid(2.08, 0.60, 0.115, 3, 0.45)
  cushion.translate(0, 0.398, 0)
  // Tailored perimeter welt piping flush along the exact cushion equator
  const weltPts: Vector3[] = []
  const contourZ = (u: number) => {
    const edgeX = Math.min(1, Math.sin(u * Math.PI) / 0.12)
    return 0.30 * (0.88 + 0.12 * Math.pow(Math.max(0.05, edgeX), 0.35))
  }
  for (let i = 0; i <= 12; i++) {
    const u = i / 12
    weltPts.push(new Vector3((u - 0.5) * 2.08, 0.398, contourZ(u)))
  }
  for (let i = 1; i < 4; i++) {
    const a = (i / 4) * Math.PI
    weltPts.push(new Vector3(1.04 + Math.sin(a) * 0.008, 0.398, Math.cos(a) * contourZ(1)))
  }
  for (let i = 0; i <= 12; i++) {
    const u = 1 - i / 12
    weltPts.push(new Vector3((u - 0.5) * 2.08, 0.398, -contourZ(u)))
  }
  for (let i = 1; i < 4; i++) {
    const a = (i / 4) * Math.PI
    weltPts.push(new Vector3(-1.04 - Math.sin(a) * 0.008, 0.398, -Math.cos(a) * contourZ(0)))
  }
  const weltCurve = new CatmullRomCurve3(weltPts, true, 'centripetal', 0.15)
  const weltGeo = new TubeGeometry(weltCurve, 34, 0.007, 5, true)
  const leatherGeo = mergeGeometries([cushion, weltGeo], false)
  cushion.dispose(); weltGeo.dispose()

  // 2. Chamfered Walnut structural apron (2.04 x 0.56 m, Y = 0.26..0.345)
  const walnutGeo = buildLoftedSurface({
    uSteps: 16,
    vSteps: 8,
    uScale: 0.42,
    vScale: 0.42,
    sample: (u, v) => {
      const x = (u - 0.5) * 2.04
      const endRound = Math.pow(Math.max(0.2, Math.min(1, Math.sin(u * Math.PI) / 0.08)), 0.4)
      const loop = v * Math.PI * 2
      const cosL = Math.cos(loop), sinL = Math.sin(loop)
      const z = cosL * 0.28 * (0.94 + 0.06 * endRound)
      const y = 0.302 + sinL * 0.043 * (0.92 + 0.08 * Math.sqrt(Math.max(0.2, 1 - cosL * cosL * 0.5)))
      return { x, y, z, uTex: x, vTex: y + z * 0.5 }
    },
  })

  // 3. Champagne sleigh legs + longitudinal stretcher + dark bronze floor glides
  const champParts: BufferGeometry[] = []
  const bronzeParts: BufferGeometry[] = []
  const sledPts = (sx: number) => new CatmullRomCurve3([
    new Vector3(sx, 0.26, -0.23),
    new Vector3(sx, 0.14, -0.228),
    new Vector3(sx, 0.030, -0.21),
    new Vector3(sx, 0.025, 0),
    new Vector3(sx, 0.030, 0.21),
    new Vector3(sx, 0.14, 0.228),
    new Vector3(sx, 0.26, 0.23),
  ], false, 'catmullrom', 0.12)
  for (const sx of [-0.74, 0.74]) {
    champParts.push(new TubeGeometry(sledPts(sx), 18, 0.016, 6, false))
    for (const gz of [-0.18, 0.18]) {
      const g = new CylinderGeometry(0.020, 0.021, 0.012, 8)
      g.translate(sx, 0.006, gz)
      bronzeParts.push(g)
    }
  }
  const rail = new CylinderGeometry(0.012, 0.012, 1.48, 8)
  rail.rotateZ(Math.PI / 2); rail.translate(0, 0.14, 0)
  champParts.push(rail)

  const champagneGeo = applyMetricBoxUVs(mergeGeometries(champParts, false), 0.7)
  champParts.forEach(p => p.dispose())
  const bronzeGeo = applyMetricBoxUVs(mergeGeometries(bronzeParts, false), 0.7)
  bronzeParts.forEach(p => p.dispose())

  return { leather: leatherGeo, walnut: walnutGeo, champagne: champagneGeo, bronze: bronzeGeo }
}

function buildLoungeChairGeometries(): FurnitureGeometrySet {
  // 1. Curved molded walnut barrel cradle shell embracing sides & back (U along arc!)
  const walnutGeo = buildLoftedSurface({
    uSteps: 22,
    vSteps: 10,
    uScale: 0.42,
    vScale: 0.42,
    sample: (u, v) => {
      const theta = (u - 0.5) * Math.PI * 1.18
      const sideDip = Math.pow(Math.max(0.25, Math.min(1, Math.sin(u * Math.PI) / 0.22)), 0.55)
      const loop = v * Math.PI * 2
      const cosL = Math.cos(loop), sinL = Math.sin(loop)
      const r = 0.405 - cosL * 0.024
      const x = r * Math.sin(theta)
      const z = -r * Math.cos(theta) + 0.04
      const baseH = 0.47 + 0.09 * sideDip
      const halfH = 0.18 + 0.06 * sideDip
      const y = baseH + sinL * halfH
      return { x, y, z, uTex: theta * 0.42, vTex: y }
    },
  })

  // 2. Plush rounded-D ivory woven seat tucked seamlessly inside the barrel walnut cradle
  const seatRaw = buildLoftedSurface({
    uSteps: 14,
    vSteps: 14,
    uScale: 0.36,
    vScale: 0.36,
    capEnds: true,
    sample: (u, v) => {
      const x = (u - 0.5) * 0.68
      const sideSoft = Math.pow(Math.max(0.18, Math.sin(u * Math.PI)), 0.45)
      const loop = v * Math.PI * 2
      const zFrac = Math.cos(loop)
      const ySign = Math.sin(loop)
      // Taper depth softly at sides so cushion wraps smoothly into circular cradle
      const halfD = 0.21 + 0.09 * sideSoft
      const z = zFrac * halfD + (zFrac > 0 ? 0.03 * sideSoft : -0.02 * sideSoft)
      const crown = ySign > 0 ? (0.58 + 0.42 * Math.sqrt(Math.max(0.1, 1 - zFrac * zFrac * 0.8))) * (0.65 + 0.35 * sideSoft) : 0.75 * (0.65 + 0.35 * sideSoft)
      const y = ySign * 0.078 * crown
      return { x, y, z, uTex: x, vTex: z + ySign * 0.05 }
    },
  })
  seatRaw.rotateX(0.03)
  seatRaw.translate(0, 0.352, 0.03)
  const backRaw = buildLoftedSurface({
    uSteps: 18,
    vSteps: 12,
    uScale: 0.36,
    vScale: 0.36,
    sample: (u, v) => {
      const theta = (u - 0.5) * Math.PI * 1.04
      const sideDip = Math.pow(Math.max(0.2, Math.min(1, Math.sin(u * Math.PI) / 0.22)), 0.6)
      const loop = v * Math.PI * 2
      const cosL = Math.cos(loop), sinL = Math.sin(loop)
      const r = 0.335 - sinL * 0.032 - cosL * 0.055
      const x = r * Math.sin(theta)
      const z = -r * Math.cos(theta) + 0.04
      const y = 0.505 + 0.08 * sideDip + sinL * (0.165 + 0.045 * sideDip)
      return { x, y, z, uTex: theta * 0.36, vTex: y }
    },
  })
  const fabricGeo = mergeGeometries([seatRaw, backRaw], false)
  seatRaw.dispose(); backRaw.dispose()

  // 3. Stitched cognac leather outer armrest cap wraps crowning both walnut side wings
  const leatherGeo = buildLoftedSurface({
    uSteps: 16,
    vSteps: 8,
    uScale: 0.40,
    vScale: 0.40,
    sample: (u, v) => {
      const theta = (u - 0.5) * Math.PI * 1.06
      const tipFade = Math.min(1, Math.sin(u * Math.PI) / 0.16)
      const armPresence = Math.pow(Math.max(0, Math.abs(u - 0.5) / 0.5 - 0.44) / 0.56, 0.8) * tipFade
      const loop = v * Math.PI * 2
      const r = 0.382 - Math.cos(loop) * (0.014 + 0.022 * armPresence)
      const x = r * Math.sin(theta)
      const z = -r * Math.cos(theta) + 0.04
      const sideDip = Math.pow(Math.max(0.25, Math.min(1, Math.sin(u * Math.PI) / 0.22)), 0.55)
      const y = 0.645 + 0.125 * sideDip + Math.sin(loop) * (0.012 + 0.015 * armPresence)
      return { x, y, z, uTex: theta * 0.4, vTex: y }
    },
  })

  // 4. Sculptural Champagne 4-star swivel pedestal + bronze floor glides
  const champParts: BufferGeometry[] = []
  const bronzeParts: BufferGeometry[] = []
  const stem = new LatheGeometry([
    new Vector2(0.036, 0.06), new Vector2(0.026, 0.12), new Vector2(0.026, 0.24), new Vector2(0.068, 0.27),
  ], 14)
  champParts.push(stem)
  for (let k = 0; k < 4; k++) {
    const ang = k * (Math.PI / 2) + Math.PI / 4
    const cos = Math.cos(ang), sin = Math.sin(ang)
    const curve = new CatmullRomCurve3([
      new Vector3(cos * 0.03, 0.08, sin * 0.03),
      new Vector3(cos * 0.18, 0.048, sin * 0.18),
      new Vector3(cos * 0.34, 0.020, sin * 0.34),
    ])
    champParts.push(new TubeGeometry(curve, 9, 0.016, 6, false))
    const g = new CylinderGeometry(0.017, 0.018, 0.012, 8)
    g.translate(cos * 0.34, 0.006, sin * 0.34)
    bronzeParts.push(g)
  }
  const champagneGeo = applyMetricBoxUVs(mergeGeometries(champParts, false), 0.7)
  champParts.forEach(p => p.dispose())
  const bronzeGeo = applyMetricBoxUVs(mergeGeometries(bronzeParts, false), 0.7)
  bronzeParts.forEach(p => p.dispose())

  return { walnut: walnutGeo, fabric: fabricGeo, leather: leatherGeo, champagne: champagneGeo, bronze: bronzeGeo }
}

function buildMarbleCoffeeTableGeometries(): FurnitureGeometrySet {
  const marble = makeTableLathe([
    [0.001, 0.364], [0.405, 0.364], [0.42, 0.376], [0.42, 0.392], [0.408, 0.40], [0.001, 0.40],
  ], 36, 2.2)
  const emperador = makeTableLathe([
    [0.24, 0.014], [0.24, 0.06], [0.195, 0.085], [0.165, 0.22], [0.185, 0.34], [0.15, 0.345],
  ], 32, 1.8)
  const champagneTop = makeTableLathe([
    [0.18, 0.34], [0.22, 0.344], [0.22, 0.364], [0.18, 0.364],
  ], 32, 1.4)
  const champagneBase = makeTableLathe([
    [0.242, 0.055], [0.248, 0.058], [0.248, 0.072], [0.240, 0.074],
  ], 32, 1.4)
  const champagne = mergeGeometries([champagneTop, champagneBase], false)
  champagneTop.dispose(); champagneBase.dispose()
  const bronze = makeTableLathe([[0.001, 0.0], [0.225, 0.0], [0.225, 0.014], [0.001, 0.014]], 24, 1.2)
  return { marble, emperador, champagne, bronze }
}

function buildMarbleSideTableGeometries(): FurnitureGeometrySet {
  const bronze = makeTableLathe([[0.001, 0.0], [0.158, 0.0], [0.158, 0.014], [0.001, 0.014]], 24, 1.2)
  const emperador = makeTableLathe([
    [0.165, 0.014], [0.168, 0.065], [0.145, 0.08], [0.001, 0.08],
  ], 28, 1.4)
  const marble = makeTableLathe([
    [0.001, 0.51], [0.228, 0.51], [0.238, 0.518], [0.238, 0.532], [0.228, 0.538], [0.001, 0.538],
  ], 32, 1.8)
  const champStem = makeTableLathe([
    [0.044, 0.08], [0.032, 0.11], [0.021, 0.44], [0.065, 0.51],
  ], 22, 1.2)
  const champRim = makeTableLathe([
    [0.236, 0.522], [0.244, 0.525], [0.244, 0.545], [0.236, 0.545],
  ], 32, 1.2)
  const champagne = mergeGeometries([champStem, champRim], false)
  champStem.dispose(); champRim.dispose()
  return { bronze, emperador, marble, champagne }
}

function calibrateFurnitureShader(
  material: MeshStandardMaterial,
  kind: 'fabric' | 'leather' | 'walnut',
) {
  material.customProgramCacheKey = () => `atrium-furniture-${kind}-v1`
  material.onBeforeCompile = shader => {
    let fs = shader.fragmentShader
    if (kind === 'fabric') {
      fs = fs.replace('#include <map_fragment>', `
        #ifdef USE_MAP
          vec4 sampledDiffuseColor = texture2D(map, vMapUv);
          vec3 weaveVar = clamp(vec3(1.0) + (sampledDiffuseColor.rgb - vec3(0.72)) * 0.88, 0.82, 1.16);
          diffuseColor.rgb *= weaveVar;
        #endif
      `)
      fs = fs.replace('#include <roughnessmap_fragment>', `
        float roughnessFactor = roughness;
        #ifdef USE_ROUGHNESSMAP
          vec4 texelRoughness = texture2D(roughnessMap, vRoughnessMapUv);
          roughnessFactor = mix(0.78, 0.94, texelRoughness.g);
        #endif
      `)
    } else if (kind === 'leather') {
      fs = fs.replace('#include <map_fragment>', `
        #ifdef USE_MAP
          vec4 sampledDiffuseColor = texture2D(map, vMapUv);
          float grain = dot(sampledDiffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          float t = clamp((grain - 0.06) * 4.2, 0.0, 1.0);
          diffuseColor.rgb = mix(vec3(0.24, 0.115, 0.055), vec3(0.52, 0.275, 0.145), t);
        #endif
      `)
      fs = fs.replace('#include <roughnessmap_fragment>', `
        float roughnessFactor = roughness;
        #ifdef USE_ROUGHNESSMAP
          vec4 texelRoughness = texture2D(roughnessMap, vRoughnessMapUv);
          roughnessFactor = mix(0.42, 0.58, texelRoughness.g);
        #endif
      `)
    } else {
      fs = fs.replace('#include <map_fragment>', `
        #ifdef USE_MAP
          vec4 sampledDiffuseColor = texture2D(map, vMapUv);
          float pore = dot(sampledDiffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          float t = clamp((pore - 0.04) * 3.8, 0.0, 1.0);
          diffuseColor.rgb = mix(vec3(0.115, 0.062, 0.032), vec3(0.32, 0.185, 0.102), t);
        #endif
      `)
      fs = fs.replace('#include <roughnessmap_fragment>', `
        float roughnessFactor = roughness;
        #ifdef USE_ROUGHNESSMAP
          vec4 texelRoughness = texture2D(roughnessMap, vRoughnessMapUv);
          roughnessFactor = mix(0.34, 0.48, texelRoughness.g);
        #endif
      `)
    }
    shader.fragmentShader = fs
  }
}

export function buildFurniture(
  planLighting: Texture,
  materials: Map<string, { finish: Finish; material: MeshStandardMaterial }>,
  anisotropy: number,
  onReady: () => void,
): FurnitureResult {
  const group = new Group()
  group.name = 'Grand Atrium furniture'

  const ownedGeos: BufferGeometry[] = []
  const ownedDisposables = new Set<{ dispose(): void }>()
  const ownedInstanced: InstancedMesh[] = []

  const getArchMat = (finish: Finish, key: string) => {
    const existing = materials.get(key)
    if (existing) return existing.material
    const mat = createAtriumMaterial(
      finish,
      'surface',
      finish === 'paving' ? planLighting : undefined,
      undefined,
      finish === 'marble' || finish === 'emperador' ? { medallionOnly: true } : undefined,
    )
    materials.set(key, { finish, material: mat })
    return mat
  }

  const fabricMat = new MeshPhysicalMaterial({
    color: '#efe7d9',
    roughness: 0.86,
    metalness: 0,
    sheen: 0.34,
    sheenRoughness: 0.76,
    sheenColor: '#f8f2e7',
    normalScale: new Vector2(0.40, 0.40),
    envMapIntensity: 0.78,
  })
  calibrateFurnitureShader(fabricMat, 'fabric')

  const leatherMat = new MeshStandardMaterial({
    color: '#ffffff',
    roughness: 0.52,
    metalness: 0,
    normalScale: new Vector2(0.36, 0.36),
    envMapIntensity: 0.94,
  })
  calibrateFurnitureShader(leatherMat, 'leather')

  const walnutMat = new MeshStandardMaterial({
    color: '#ffffff',
    roughness: 0.40,
    metalness: 0,
    normalScale: new Vector2(0.24, 0.24),
    envMapIntensity: 0.88,
  })
  calibrateFurnitureShader(walnutMat, 'walnut')

  ownedDisposables.add(fabricMat)
  ownedDisposables.add(leatherMat)
  ownedDisposables.add(walnutMat)

  const finishMats: Record<PartFinish, Material> = {
    fabric: fabricMat,
    leather: leatherMat,
    walnut: walnutMat,
    champagne: getArchMat('champagne', 'champagne:furniture'),
    bronze: getArchMat('bronze', 'bronze:furniture'),
    marble: getArchMat('marble', 'marble:furniture'),
    emperador: getArchMat('emperador', 'emperador:furniture'),
  }

  const builders: Record<FurnitureStyle, () => FurnitureGeometrySet> = {
    'curved-sofa': buildCurvedSofaGeometries,
    'designer-bench': buildDesignerBenchGeometries,
    'lounge-chair': buildLoungeChairGeometries,
    'marble-coffee-table': buildMarbleCoffeeTableGeometries,
    'marble-side-table': buildMarbleSideTableGeometries,
  }

  const byStyle = new Map<FurnitureStyle, FurniturePlacement[]>()
  for (const placement of atriumFurniturePlacements) {
    const list = byStyle.get(placement.style) ?? []
    list.push(placement)
    byStyle.set(placement.style, list)
  }

  for (const [style, items] of byStyle) {
    const parts = builders[style]()
    for (const g of Object.values(parts)) {
      if (g) ownedGeos.push(g)
    }

    const groundItems = items.filter(p => p.level === 0)
    const upperItems = items.filter(p => p.level > 0)

    for (const [subset, isGround] of [[groundItems, true], [upperItems, false]] as const) {
      if (subset.length === 0) continue
      for (const [partName, geo] of Object.entries(parts) as [PartFinish, BufferGeometry | undefined][]) {
        if (!geo) continue
        const inst = new InstancedMesh(geo, finishMats[partName], subset.length)
        inst.name = `furniture ${style} ${partName} ${isGround ? 'g' : 'u'}`
        inst.castShadow = isGround && partName !== 'bronze'
        inst.receiveShadow = true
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

  // Load Fabric036, Leather033A & Wood067 cleanly with AbortController network cancellation & strict disposal.
  const controller = new AbortController()
  let disposed = false
  const baseUrl = `${import.meta.env.BASE_URL}textures/materials/`

  const textureJobs: {
    mat: MeshStandardMaterial
    slot: 'map' | 'normalMap' | 'roughnessMap'
    path: string
  }[] = [
    { mat: fabricMat, slot: 'map', path: 'fabric036/Fabric036_1K-JPG_Color.jpg' },
    { mat: fabricMat, slot: 'normalMap', path: 'fabric036/Fabric036_512-JPG_NormalGL.jpg' },
    { mat: fabricMat, slot: 'roughnessMap', path: 'fabric036/Fabric036_512-JPG_Roughness.jpg' },
    { mat: leatherMat, slot: 'map', path: 'leather033a/Leather033A_1K-JPG_Color.jpg' },
    { mat: leatherMat, slot: 'normalMap', path: 'leather033a/Leather033A_512-JPG_NormalGL.jpg' },
    { mat: leatherMat, slot: 'roughnessMap', path: 'leather033a/Leather033A_512-JPG_Roughness.jpg' },
    { mat: walnutMat, slot: 'map', path: 'wood067/Wood067_512-JPG_Color.jpg' },
    { mat: walnutMat, slot: 'normalMap', path: 'wood067/Wood067_512-JPG_NormalGL.jpg' },
    { mat: walnutMat, slot: 'roughnessMap', path: 'wood067/Wood067_512-JPG_Roughness.jpg' },
  ]

  function decodeBlobImage(blob: Blob): Promise<HTMLImageElement | null> {
    return new Promise(resolve => {
      const objectUrl = URL.createObjectURL(blob)
      const img = new Image()
      img.decoding = 'async'
      img.onload = () => {
        URL.revokeObjectURL(objectUrl)
        resolve(img)
      }
      img.onerror = () => {
        URL.revokeObjectURL(objectUrl)
        resolve(null)
      }
      img.src = objectUrl
    })
  }

  async function loadFurnitureTextures() {
    let anyUpdated = false
    await Promise.all(
      textureJobs.map(async ({ mat, slot, path }) => {
        try {
          const response = await fetch(baseUrl + path, { signal: controller.signal })
          if (!response.ok) return
          const blob = await response.blob()
          if (disposed || controller.signal.aborted) return
          const img = await decodeBlobImage(blob)
          if (disposed || controller.signal.aborted || !img) return
          const tex = new Texture(img)
          tex.name = path
          tex.colorSpace = slot === 'map' ? SRGBColorSpace : NoColorSpace
          tex.wrapS = tex.wrapT = RepeatWrapping
          tex.minFilter = LinearMipmapLinearFilter
          tex.magFilter = LinearFilter
          tex.anisotropy = anisotropy
          tex.generateMipmaps = true
          tex.needsUpdate = true
          ownedDisposables.add(tex)
          mat[slot] = tex
          anyUpdated = true
        } catch (err) {
          if (!disposed && !(err instanceof DOMException && err.name === 'AbortError')) {
            console.warn(`[MallVerse] Failed to load furniture texture ${path}:`, err)
          }
        }
      }),
    )

    if (!disposed && !controller.signal.aborted) {
      if (anyUpdated) {
        fabricMat.needsUpdate = true
        leatherMat.needsUpdate = true
        walnutMat.needsUpdate = true
      }
      onReady()
    }
  }

  void loadFurnitureTextures()

  return {
    group,
    dispose() {
      disposed = true
      controller.abort()
      for (const inst of ownedInstanced) inst.dispose()
      for (const geo of ownedGeos) geo.dispose()
      for (const res of ownedDisposables) res.dispose()
      ownedDisposables.clear()
    },
  }
}
