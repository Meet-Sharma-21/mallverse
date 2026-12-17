import {
  BufferGeometry, Float32BufferAttribute, Group, Mesh, Path, Shape, ShapeGeometry,
} from 'three'
import { createFloorReflection, type FloorReflectionOptions } from './floorReflector'
import { createAtriumMaterial, type Finish, type FloorUniforms } from './materials'
import type { MeshStandardMaterial } from 'three'

export type FloorPatternResult = {
  group: Group
  markReflectionDirty: () => void
  dispose: () => void
}

function appendQuadXZ(
  pos: number[],
  uv: number[],
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  y = 0,
  uvScale = 1,
) {
  pos.push(
    x0, y, z0, x0, y, z1, x1, y, z0,
    x0, y, z1, x1, y, z1, x1, y, z0,
  )
  const w = (x1 - x0) * uvScale
  const d = (z1 - z0) * uvScale
  uv.push(
    0, 0, 0, d, w, 0,
    0, d, w, d, w, 0,
  )
}

function appendAnnularWedges(
  pos: number[],
  uv: number[],
  rInner: number,
  rOuter: number,
  segments: number,
  gapMetres: number,
  y = 0,
  tileRepeat = 3.4,
) {
  const rMid = (rInner + rOuter) / 2
  const halfGapAngle = gapMetres / (2 * rMid)
  const step = (Math.PI * 2) / segments
  const radialLen = (rOuter - rInner) / tileRepeat

  for (let i = 0; i < segments; i++) {
    const a0 = i * step + halfGapAngle
    const a1 = (i + 1) * step - halfGapAngle
    if (a1 <= a0) continue

    const c0 = Math.cos(a0), s0 = Math.sin(a0)
    const c1 = Math.cos(a1), s1 = Math.sin(a1)

    const p0x = rInner * c0, p0z = rInner * s0
    const p1x = rOuter * c0, p1z = rOuter * s0
    const p2x = rOuter * c1, p2z = rOuter * s1
    const p3x = rInner * c1, p3z = rInner * s1

    pos.push(
      p0x, y, p0z, p3x, y, p3z, p1x, y, p1z,
      p1x, y, p1z, p3x, y, p3z, p2x, y, p2z,
    )

    // Give each cut stone wedge its own deterministic offset/rotation inside the slab sheet.
    const arcLen = (rOuter * (a1 - a0)) / tileRepeat
    const uOff = ((i * 0.618034) % 1)
    const vOff = ((i * 0.381966) % 1)
    if (i % 2 === 0) {
      uv.push(
        uOff, vOff,
        uOff + arcLen, vOff,
        uOff, vOff + radialLen,
        uOff, vOff + radialLen,
        uOff + arcLen, vOff,
        uOff + arcLen, vOff + radialLen,
      )
    } else {
      uv.push(
        uOff, vOff,
        uOff, vOff + arcLen,
        uOff + radialLen, vOff,
        uOff + radialLen, vOff,
        uOff, vOff + arcLen,
        uOff + radialLen, vOff + arcLen,
      )
    }
  }
}

function appendContinuousRing(
  pos: number[],
  uv: number[],
  rInner: number,
  rOuter: number,
  segments: number,
  y = 0,
) {
  const step = (Math.PI * 2) / segments
  let arc = 0
  const dr = rOuter - rInner
  for (let i = 0; i < segments; i++) {
    const a0 = i * step
    const a1 = (i + 1) * step
    const segArc = ((rInner + rOuter) / 2) * step
    const c0 = Math.cos(a0), s0 = Math.sin(a0)
    const c1 = Math.cos(a1), s1 = Math.sin(a1)

    const p0x = rInner * c0, p0z = rInner * s0
    const p1x = rOuter * c0, p1z = rOuter * s0
    const p2x = rOuter * c1, p2z = rOuter * s1
    const p3x = rInner * c1, p3z = rInner * s1

    pos.push(
      p0x, y, p0z, p3x, y, p3z, p1x, y, p1z,
      p1x, y, p1z, p3x, y, p3z, p2x, y, p2z,
    )
    uv.push(
      arc, 0, arc + segArc, 0, arc, dr,
      arc, dr, arc + segArc, 0, arc + segArc, dr,
    )
    arc += segArc
  }
}

function makeSurfaceGeometry(pos: number[], uv: number[]) {
  const geo = new BufferGeometry()
  geo.setAttribute('position', new Float32BufferAttribute(pos, 3))
  geo.setAttribute('uv', new Float32BufferAttribute(uv, 2))
  geo.computeVertexNormals()
  return geo
}

// Build the Y = 0 signature ground-floor marble field, Emperador borders,
// concentric medallion rings around the fountain, and brushed champagne inlays
// without overlapping coplanar geometry or z-fighting.
export function buildFloorPattern(
  planLighting: FloorUniforms['tAtriumPlan']['value'],
  materials: Map<string, { finish: Finish; material: MeshStandardMaterial }>,
  reflectionOptions?: FloorReflectionOptions,
): FloorPatternResult {
  const group = new Group()
  group.name = 'Signature atrium floor'
  const geometries: BufferGeometry[] = []

  // 1. Primary Calacatta-style Marble012 field + medallion ring + arrival runner
  const fieldShape = new Shape()
  fieldShape.moveTo(-19.20, -16.20)
  fieldShape.lineTo(19.20, -16.20)
  fieldShape.lineTo(19.20, 16.20)
  fieldShape.lineTo(-19.20, 16.20)
  fieldShape.closePath()
  const medallionHole = new Path()
  medallionHole.absarc(0, 0, 10.27, 0, Math.PI * 2, true)
  fieldShape.holes.push(medallionHole)

  const centralFieldGeo = new ShapeGeometry(fieldShape, 72)
  centralFieldGeo.rotateX(-Math.PI / 2)
  geometries.push(centralFieldGeo)

  const whitePos: number[] = []
  const whiteUv: number[] = []
  // Medallion Calacatta ring (r = 5.93 .. 8.80 m) in radial wedges with 16 mm mortar gaps
  appendAnnularWedges(whitePos, whiteUv, 5.93, 8.80, 32, 0.016, 0, 3.6)
  // Concourse surrounding rectangles outside the 40x34 opening border, inside 60x54 perimeter borders
  appendQuadXZ(whitePos, whiteUv, -29.23, -26.23, -20.00, 26.23)
  appendQuadXZ(whitePos, whiteUv, 20.00, -26.23, 29.23, 26.23)
  appendQuadXZ(whitePos, whiteUv, -20.00, -26.23, 20.00, -17.00)
  appendQuadXZ(whitePos, whiteUv, -20.00, 17.00, 20.00, 26.23)
  // Connect cleanly across the south arrival threshold (X = -5.90 .. 5.90, Z = 26.23 .. 39.75)
  appendQuadXZ(whitePos, whiteUv, -5.90, 26.23, 5.90, 39.75, 0, 0.25)

  const whiteExtraGeo = makeSurfaceGeometry(whitePos, whiteUv)
  geometries.push(whiteExtraGeo)

  // 2. Contrasting Light Emperador Marble008 borders and concentric medallion rings
  const empPos: number[] = []
  const empUv: number[] = []
  // Inner Emperador apron around fountain (r = 4.22 .. 5.85 m)
  appendAnnularWedges(empPos, empUv, 4.22, 5.85, 28, 0.016, 0, 3.0)
  // Outer Emperador medallion border ring (r = 8.88 .. 10.20 m)
  appendAnnularWedges(empPos, empUv, 8.88, 10.20, 40, 0.016, 0, 3.0)
  // Opening perimeter Emperador ribbon (0.74 m wide inside +-19.94, +-16.94)
  appendQuadXZ(empPos, empUv, -19.94, -16.94, -19.20, 16.94)
  appendQuadXZ(empPos, empUv, 19.20, -16.94, 19.94, 16.94)
  appendQuadXZ(empPos, empUv, -19.20, -16.94, 19.20, -16.20)
  appendQuadXZ(empPos, empUv, -19.20, 16.20, 19.20, 16.94)
  // Outer concourse storefront & core apron Emperador borders (open at arrival spine +-6.55)
  appendQuadXZ(empPos, empUv, -30.00, -27.00, -29.28, 27.00)
  appendQuadXZ(empPos, empUv, 29.28, -27.00, 30.00, 27.00)
  appendQuadXZ(empPos, empUv, -29.28, -27.00, 29.28, -26.28)
  appendQuadXZ(empPos, empUv, -29.28, 26.28, -6.55, 27.00)
  appendQuadXZ(empPos, empUv, 6.55, 26.28, 29.28, 27.00)
  // Arrival lobby Emperador flanking runner borders
  appendQuadXZ(empPos, empUv, -6.55, 26.28, -5.95, 39.75, 0, 0.35)
  appendQuadXZ(empPos, empUv, 5.95, 26.28, 6.55, 39.75, 0, 0.35)

  const empGeo = makeSurfaceGeometry(empPos, empUv)
  geometries.push(empGeo)

  // 3. Brushed champagne-metal concentric & border inlays
  const inlayPos: number[] = []
  const inlayUv: number[] = []
  appendContinuousRing(inlayPos, inlayUv, 4.10, 4.22, 64, 0)
  appendContinuousRing(inlayPos, inlayUv, 5.85, 5.93, 64, 0)
  appendContinuousRing(inlayPos, inlayUv, 8.80, 8.88, 72, 0)
  appendContinuousRing(inlayPos, inlayUv, 10.20, 10.27, 72, 0)
  // Opening frame champagne border (0.06 m wide at +-20, +-17)
  appendQuadXZ(inlayPos, inlayUv, -20.00, -17.00, -19.94, 17.00)
  appendQuadXZ(inlayPos, inlayUv, 19.94, -17.00, 20.00, 17.00)
  appendQuadXZ(inlayPos, inlayUv, -19.94, -17.00, 19.94, -16.94)
  appendQuadXZ(inlayPos, inlayUv, -19.94, 16.94, 19.94, 17.00)
  // Outer concourse inner pinstripe (0.05 m wide at +-29.28, +-26.28)
  appendQuadXZ(inlayPos, inlayUv, -29.28, -26.28, -29.23, 26.28)
  appendQuadXZ(inlayPos, inlayUv, 29.23, -26.28, 29.28, 26.28)
  appendQuadXZ(inlayPos, inlayUv, -29.23, -26.28, 29.23, -26.23)
  appendQuadXZ(inlayPos, inlayUv, -29.23, 26.23, -6.55, 26.28)
  appendQuadXZ(inlayPos, inlayUv, 6.55, 26.23, 29.23, 26.28)
  // Arrival runner inner champagne fillets
  appendQuadXZ(inlayPos, inlayUv, -5.95, 26.23, -5.90, 39.75)
  appendQuadXZ(inlayPos, inlayUv, 5.90, 26.23, 5.95, 39.75)

  const inlayGeo = makeSurfaceGeometry(inlayPos, inlayUv)
  geometries.push(inlayGeo)

  // 4. Recessed mortar sub-plane beneath medallion wedge joints + flush 4 m slab grout strips outside medallion
  const groutPos: number[] = []
  const groutUv: number[] = []
  appendContinuousRing(groutPos, groutUv, 4.10, 10.27, 64, -0.0015)
  // Opaque structural sub-slab backing under the entire 60x54 floor + arrival runner
  appendQuadXZ(groutPos, groutUv, -30, -27, 30, 27, -0.004)
  appendQuadXZ(groutPos, groutUv, -6.55, 27, 6.55, 40, -0.004)

  // Crisp 24 mm floor joints across the rectangular Marble012 field (skipped inside r < 10.35 and across borders)
  const jw = 0.012
  for (let x = -28; x <= 28; x += 4) {
    if (Math.abs(x) === 20) continue
    const segments: [number, number][] = Math.abs(x) < 10.35
      ? [[-26.23, -17.00], [-16.20, -Math.sqrt(10.35 * 10.35 - x * x)], [Math.sqrt(10.35 * 10.35 - x * x), 16.20], [17.00, 26.23]]
      : [[-26.23, -17.00], [-16.20, 16.20], [17.00, 26.23]]
    for (const [z0, z1] of segments) {
      if (z1 - z0 > 0.2) appendQuadXZ(groutPos, groutUv, x - jw, z0, x + jw, z1, 0.001)
    }
  }
  for (let z = -24; z <= 24; z += 4) {
    const segments: [number, number][] = Math.abs(z) < 10.35
      ? [[-29.23, -20.00], [-19.20, -Math.sqrt(10.35 * 10.35 - z * z)], [Math.sqrt(10.35 * 10.35 - z * z), 19.20], [20.00, 29.23]]
      : [[-29.23, -20.00], [-19.20, 19.20], [20.00, 29.23]]
    for (const [x0, x1] of segments) {
      if (x1 - x0 > 0.2) appendQuadXZ(groutPos, groutUv, x0, z - jw, x1, z + jw, 0.001)
    }
  }
  const groutGeo = makeSurfaceGeometry(groutPos, groutUv)
  geometries.push(groutGeo)

  // Construct meshes and bind shared planar reflection uniforms across BOTH Marble012 and Marble008
  const primaryFloorMesh = new Mesh(centralFieldGeo)
  primaryFloorMesh.name = 'marble central floor'
  primaryFloorMesh.receiveShadow = true

  const floorReflector = createFloorReflection(primaryFloorMesh, group, 0, reflectionOptions)
  const floorUniforms: FloorUniforms = {
    tFloorReflection: floorReflector.textureUniform,
    tFloorReflectionMatrix: floorReflector.matrixUniform,
    tAtriumPlan: { value: planLighting },
  }

  const calacattaGroundMat = createAtriumMaterial('marble', 'surface', planLighting, floorUniforms)
  const emperadorGroundMat = createAtriumMaterial('emperador', 'surface', planLighting, floorUniforms)
  const champagneInlayMat = createAtriumMaterial('champagne', 'surface', planLighting)
  const groutMat = createAtriumMaterial('paving', 'surface', planLighting)

  materials.set('marble:ground', { finish: 'marble', material: calacattaGroundMat })
  materials.set('emperador:ground', { finish: 'emperador', material: emperadorGroundMat })
  materials.set('champagne:floor-inlay', { finish: 'champagne', material: champagneInlayMat })
  materials.set('paving:floor-grout', { finish: 'paving', material: groutMat })

  primaryFloorMesh.material = calacattaGroundMat

  const whiteExtraMesh = new Mesh(whiteExtraGeo, calacattaGroundMat)
  whiteExtraMesh.name = 'marble concourse and medallion'
  whiteExtraMesh.receiveShadow = true

  const emperadorMesh = new Mesh(empGeo, emperadorGroundMat)
  emperadorMesh.name = 'emperador borders and medallion'
  emperadorMesh.receiveShadow = true

  const inlayMesh = new Mesh(inlayGeo, champagneInlayMat)
  inlayMesh.name = 'champagne floor inlays'
  inlayMesh.receiveShadow = true

  const groutMesh = new Mesh(groutGeo, groutMat)
  groutMesh.name = 'marble slab grout joints'
  groutMesh.receiveShadow = true

  group.add(primaryFloorMesh, whiteExtraMesh, emperadorMesh, inlayMesh, groutMesh)

  return {
    group,
    markReflectionDirty: () => floorReflector.markDirty(),
    dispose() {
      floorReflector.dispose()
      for (const g of geometries) g.dispose()
    },
  }
}
