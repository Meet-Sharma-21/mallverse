import {
  BoxGeometry, CylinderGeometry, Group, InstancedMesh, Matrix4, Mesh,
  MeshStandardMaterial, Quaternion, Vector3, Float32BufferAttribute, BufferGeometry,
} from 'three'
import type { buildExterior } from '../exterior/architecture'
import { atriumLayout, nexTechStorefront, storefronts, transport } from './layout'
import { buildChandelier } from './chandelier'
import { buildDirectories } from './directories'
import { buildFloorPattern } from './floorPattern'
import type { FloorReflectionOptions } from './floorReflector'
import { buildFountain } from './fountain'
import { buildFurniture } from './furniture'
import { buildLandscaping } from './landscaping'
import { createAtriumPlanLighting } from './lighting'
import { createAtriumMaterial, loadAtriumMaterials, type Finish } from './materials'
import type { GeometryShape } from './surfaceUV'

type Point = readonly [number, number, number]
type Point2 = readonly [number, number]
type Shape = 'box' | 'column'
type Build = ReturnType<typeof createBatches>

function createBatches(
  anisotropy: number,
  onReady: () => void,
  onTrackSettled: (track: 'furniture' | 'landscaping') => void,
  { reflectionOptions, connectedNexTech = false, lightingData, shared }: AtriumBuildOptions,
) {
  const group = new Group()
  group.name = 'Grand Atrium architecture'
  const lantern = new Group()
  lantern.name = 'Grand Atrium skylight structure'
  let target = group
  const geometry = { box: new BoxGeometry(), column: new CylinderGeometry(0.46, 0.5, 1, 20) }
  const materials = new Map<string, { finish: Finish; material: MeshStandardMaterial }>()
  const instances = new Map<string, { shape: Shape; finish: Finish; transforms: Matrix4[]; target: Group }>()
  const surfaces = new Map<string, { vertices: number[]; uvs: number[]; finish: Finish; target: Group }>()
  const owned = new Set<BufferGeometry>(Object.values(geometry))
  const meshes: InstancedMesh[] = []

  const planLighting = createAtriumPlanLighting(lightingData)
  const floorPattern = buildFloorPattern(planLighting, materials, reflectionOptions)
  const fountain = buildFountain(planLighting, materials)
  const notifyTrack = (track: 'furniture' | 'landscaping') => {
    floorPattern.markReflectionDirty()
    onReady()
    onTrackSettled(track)
  }
  const furniture = buildFurniture(planLighting, materials, anisotropy, () => notifyTrack('furniture'))
  const landscaping = buildLandscaping(planLighting, materials, anisotropy, () => notifyTrack('landscaping'), shared?.fern)
  const chandelier = buildChandelier(materials)
  const directories = buildDirectories(planLighting, materials, anisotropy, connectedNexTech)

  function material(finish: Finish, shape: GeometryShape) {
    const key = `${finish}:${shape}`
    let existing = materials.get(key)
    if (!existing) {
      existing = { finish, material: createAtriumMaterial(finish, shape, planLighting) }
      materials.set(key, existing)
    }
    return existing.material
  }

  function instance(shape: Shape, finish: Finish, at: Point, size: Point, rotation = new Quaternion()) {
    const key = `${target.id}:${finish} ${shape}`
    let batch = instances.get(key)
    if (!batch) {
      batch = { shape, finish, transforms: [], target }
      instances.set(key, batch)
    }
    batch.transforms.push(new Matrix4().compose(new Vector3(...at), rotation, new Vector3(...size)))
  }

  function beam(finish: Finish, a: Point, b: Point, width: number, depth = width) {
    const start = new Vector3(...a)
    const vector = new Vector3(...b).sub(start)
    const length = vector.length()
    const rotation = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), vector.normalize())
    instance('box', finish, start.addScaledVector(vector, length / 2).toArray(), [width, length, depth], rotation)
  }

  return {
    group, lantern, instance, beam,
    separateLantern() { target = lantern },
    box: (finish: Finish, at: Point, size: Point) => instance('box', finish, at, size),
    face(finish: Finish, a: Point, b: Point, c: Point, d: Point, uvQuad?: readonly [Point2, Point2, Point2, Point2]) {
      const key = `${target.id}:${finish}`
      let surface = surfaces.get(key)
      if (!surface) {
        surface = { vertices: [], uvs: [], finish, target }
        surfaces.set(key, surface)
      }
      surface.vertices.push(...a, ...b, ...d, ...b, ...c, ...d)
      if (uvQuad) {
        const [ua, ub, uc, ud] = uvQuad
        surface.uvs.push(...ua, ...ub, ...ud, ...ub, ...uc, ...ud)
      } else {
        const uLen = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
        const vLen = Math.hypot(d[0] - a[0], d[1] - a[1], d[2] - a[2])
        surface.uvs.push(0, 0, uLen, 0, 0, vLen, uLen, 0, uLen, vLen, 0, vLen)
      }
    },
    finish() {
      group.add(floorPattern.group, fountain.group, furniture.group, landscaping.group, chandelier.group, directories.group)
      for (const { shape, finish, transforms, target: parent } of instances.values()) {
        const mesh = new InstancedMesh(geometry[shape], material(finish, shape), transforms.length)
        transforms.forEach((transform, index) => mesh.setMatrixAt(index, transform))
        mesh.computeBoundingSphere()
        mesh.name = `${finish} ${shape}`
        mesh.castShadow = shape === 'column'
        mesh.receiveShadow = finish !== 'diffuser' && finish !== 'glass'
        meshes.push(mesh)
        parent.add(mesh)
      }
      for (const { finish, vertices, uvs, target: parent } of surfaces.values()) {
        const meshGeometry = new BufferGeometry()
        meshGeometry.setAttribute('position', new Float32BufferAttribute(vertices, 3))
        meshGeometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2))
        meshGeometry.computeVertexNormals()
        owned.add(meshGeometry)
        const mesh = new Mesh(meshGeometry, material(finish, 'surface'))
        mesh.name = `${finish} architectural surfaces`
        mesh.receiveShadow = finish !== 'diffuser' && finish !== 'glass'
        parent.add(mesh)
      }
    },
    loadMaterials: (matAnisotropy: number, onMatReady: () => void) => loadAtriumMaterials(materials, matAnisotropy, () => {
      floorPattern.markReflectionDirty()
      onMatReady()
    }, shared?.textures),
    markReflectionDirty: () => floorPattern.markReflectionDirty(),
    updateFountain: fountain.update,
    dispose() {
      directories.dispose()
      chandelier.dispose()
      furniture.dispose()
      landscaping.dispose()
      fountain.dispose()
      floorPattern.dispose()
      planLighting.dispose()
      for (const mesh of meshes) mesh.dispose()
      for (const resource of owned) resource.dispose()
      for (const { material: mat } of materials.values()) mat.dispose()
    },
  }
}

const { building, skylight, opening, concourse, arrival, ceilingClearance } = atriumLayout
const halfX = opening.x[1], halfZ = opening.z[1]
const slab = 0.24

// The arcs lie outside the exact structural aperture. The 1 m strip next to
// each side reservation stays within the balcony edge and guard assembly.
function roundedEdge(offset: number, y: number): Point[] {
  const points: Point[] = []
  for (let corner = 0; corner < 4; corner++) {
    const x = (corner === 0 || corner === 3 ? 1 : -1) * halfX
    const z = (corner < 2 ? 1 : -1) * halfZ
    for (let segment = 0; segment <= 6; segment++) {
      const angle = (corner + segment / 6) * Math.PI / 2
      points.push([x + offset * Math.cos(angle), y, z + offset * Math.sin(angle)])
    }
  }
  return points
}

function bendBand(scene: Build, finish: Finish, low: readonly Point[], high: readonly Point[], downward = false) {
  let u = 0
  low.forEach((point, i) => {
    const next = (i + 1) % low.length
    const seg = Math.hypot(low[next][0] - point[0], low[next][1] - point[1], low[next][2] - point[2])
    const v0 = Math.hypot(high[i][0] - point[0], high[i][1] - point[1], high[i][2] - point[2])
    const v1 = Math.hypot(high[next][0] - low[next][0], high[next][1] - low[next][1], high[next][2] - low[next][2])
    const uNext = u + seg
    if (downward) {
      scene.face(finish, point, high[i], high[next], low[next], [[u, 0], [u, v0], [uNext, v1], [uNext, 0]])
    } else {
      scene.face(finish, point, low[next], high[next], high[i], [[u, 0], [uNext, 0], [uNext, v1], [u, v0]])
    }
    u = uNext
  })
}

function addBalcony(scene: Build, level: number, index: number) {
  const deckY = level - slab / 2
  const soffit = building.levels[index - 1] + ceilingClearance[index - 1]
  const sideWidth = concourse.x[1] - halfX
  const endDepth = concourse.z[1] - halfZ
  for (const side of [-1, 1]) {
    scene.box('marble', [side * (halfX + sideWidth / 2), deckY, 0], [sideWidth, slab, 2 * halfZ])
    scene.box('marble', [0, deckY, side * (halfZ + endDepth / 2)], [2 * concourse.x[1], slab, endDepth])
    // Finish the rear of the visual shell all the way to the next deck or roof.
    const upperY = building.levels[index + 1] ?? building.roof
    const height = upperY - level
    if (index === 1) {
      // Close the ground ceiling plenum behind the recessed edge detail.
      const plenum = level - soffit
      scene.box('ivory', [side * (concourse.x[1] + 0.22), soffit + plenum / 2, 0], [0.44, plenum, 54])
      scene.box('ivory', [0, soffit + plenum / 2, side * (concourse.z[1] + 0.22)], [60, plenum, 0.44])
    }
    scene.box('ivory', [side * (concourse.x[1] + 0.42), level + height / 2, 0], [0.40, height, 54])
    scene.box('ivory', [0, level + height / 2, side * (concourse.z[1] + 0.42)], [60, height, 0.40])
    const shop = (finish: Finish, along: number, offset: number, y: number, w: number, h: number, d: number) => {
      scene.box(finish, [side * (concourse.x[1] + offset), level + y, along], [d, h, w])
      scene.box(finish, [along, level + y, side * (concourse.z[1] + offset)], [w, h, d])
    }
    for (const [bay, coordinate] of [-20, -12, -4, 4, 12, 20].entries()) {
      shop('limestone', coordinate, 0.35, 2.15, 7.5, 4.28, 0.48)
      shop(bay % 2 ? 'showcaseWarm' : 'showcaseCool', coordinate, 0.095, 1.70, 6.4, 3.16, 0.03)
      shop('diffuser', coordinate, 0.062, 3.24, 6.1, 0.05, 0.032)
      shop('bronze', coordinate, 0.08, 3.69, 6.4, 0.64, 0.15)
      shop('champagne', coordinate, 0.09, 3.34, 6.4, 0.036, 0.16)
      shop('pearl', coordinate, 0.10, 0.13, 6.4, 0.26, 0.16)
      for (const offset of [-3.2, -1.43, 1.43, 3.2]) {
        shop('champagne', coordinate + offset, 0.032, 1.74, 0.054, 3.16, 0.064)
      }
      shop('bronze', coordinate, 0.02, 2.58, 2.9, 0.045, 0.04)
      const xg = side * (concourse.x[1] + 0.042)
      const zg = side * (concourse.z[1] + 0.042)
      scene.face('glass',
        [xg, level + 0.26, coordinate - 3.18],
        [xg, level + 0.26, coordinate + 3.18],
        [xg, level + 3.32, coordinate + 3.18],
        [xg, level + 3.32, coordinate - 3.18])
      scene.face('glass',
        [coordinate - 3.18, level + 0.26, zg],
        [coordinate + 3.18, level + 0.26, zg],
        [coordinate + 3.18, level + 3.32, zg],
        [coordinate - 3.18, level + 3.32, zg])
    }
  }

  // The previous level's ceiling wraps the slab using a bronze shadow gap.
  // Stepped offsets soften the corners while preserving the exact clear void.
  const lip = roundedEdge(0.045, level - 0.241)
  const shoulder = roundedEdge(0.14, level - 0.36)
  const lowerEdge = roundedEdge(0.36, level - 0.53)
  const cove = roundedEdge(0.55, soffit + 0.10)
  bendBand(scene, 'champagne', roundedEdge(0.055, level - 0.28), lip)
  bendBand(scene, 'pearl', roundedEdge(0.055, level - 0.28), shoulder, true)
  bendBand(scene, 'ivory', shoulder, lowerEdge, true)
  bendBand(scene, 'champagne', lowerEdge, roundedEdge(0.42, level - 0.56), true)
  bendBand(scene, 'bronze', roundedEdge(0.42, level - 0.56), cove, true)
  bendBand(scene, 'diffuser', roundedEdge(0.62, soffit + 0.09), roundedEdge(0.74, soffit + 0.09), true)
  bendBand(scene, 'limestone', roundedEdge(0.74, soffit + 0.085), roundedEdge(0.96, soffit))
  const ceilingEdge = roundedEdge(1.35, soffit)
  bendBand(scene, 'pearl', ceilingEdge, roundedEdge(0.96, soffit), true)
  const perimeter = ceilingEdge.map(([x, y, z]): Point => [x < 0 ? -30 : 30, y, z < 0 ? -27 : 27])
  bendBand(scene, 'pearl', perimeter, ceilingEdge, true)

  const sill = roundedEdge(0.78, level + 0.105)
  const cap = roundedEdge(0.78, level + 1.10)
  for (const [i, point] of sill.entries()) {
    const next = (i + 1) % sill.length
    const distance = Math.hypot(sill[next][0] - point[0], sill[next][2] - point[2])
    const divisions = distance < 1 && i % 7 !== 0 ? 0 : Math.ceil(distance / 2.4)
    for (let k = 0; k < divisions; k++) {
      const t = k / divisions
      const x = point[0] + (sill[next][0] - point[0]) * t
      const z = point[2] + (sill[next][2] - point[2]) * t
      scene.beam('champagne', [x, level + 0.03, z], [x, level + 1.10, z], 0.036)
    }
    scene.beam('champagne', cap[i], cap[next], 0.052, 0.075)
    scene.beam('bronze', point, sill[next], 0.064)
  }
  bendBand(scene, 'glass', sill, cap)
  // Mark out the reserved escalator bays as infilled slabs in this preview.
  for (const { x, z } of transport.escalators) {
    scene.box('paving', [(x[0] + x[1]) / 2, level + 0.003, 0], [x[1] - x[0], 0.006, z[1] - z[0]])
  }
}

function addSkylight(scene: Build, connectedPortal: boolean) {
  const { roof } = building
  const soffit = building.levels[3] + ceilingClearance[3]
  const roofLining = connectedPortal ? roof - 0.16 : roof
  const coffer = roundedEdge(0.95, soffit)
  const perimeter = coffer.map(([x, y, z]): Point =>
    [x < 0 ? -concourse.x[1] : concourse.x[1], y, z < 0 ? -concourse.z[1] : concourse.z[1]])
  bendBand(scene, 'pearl', perimeter, coffer, true)
  bendBand(scene, 'ivory', coffer, roundedEdge(0.5, roofLining))
  bendBand(scene, 'diffuser', roundedEdge(0.96, soffit - 0.003), roundedEdge(1.03, soffit - 0.003), true)
  const segments = 48
  const ellipse = (a: number, t: number, y: number): Point =>
    [skylight.x[1] * t * Math.cos(a), y, skylight.z[1] * t * Math.sin(a)]
  const section = (a: number, r: number) => ellipse(a, r, skylight.crest - (skylight.crest - skylight.eave) * r * r)
  for (let i = 0; i < segments; i++) {
    const a = i * 2 * Math.PI / segments, b = (i + 1) * 2 * Math.PI / segments
    const rim = (angle: number) => ellipse(angle, 1 / Math.max(Math.abs(Math.cos(angle)), Math.abs(Math.sin(angle))), roofLining)
    const stretch = ([x, y, z]: Point): Point => [x * concourse.x[1] / halfX, y, z * concourse.z[1] / halfZ]
    const roofA = stretch(rim(a)), roofB = stretch(rim(b))
    scene.face('ivory', roofA, roofB, ellipse(b, 1.16, roofLining), ellipse(a, 1.16, roofLining))
    scene.face('pearl', ellipse(a, 1.16, roofLining), ellipse(b, 1.16, roofLining), ellipse(b, 1.14, skylight.eave), ellipse(a, 1.14, skylight.eave))
    const seatA = ellipse(a, 1.013, skylight.eave - 0.16)
    const seatB = ellipse(b, 1.013, skylight.eave - 0.16)
    scene.face('champagne', ellipse(a, 1.14, skylight.eave), ellipse(b, 1.14, skylight.eave), seatB, seatA)
    scene.beam('bronze', seatA, seatB, 0.23, 0.29)
    if (i % 2 === 0) {
      scene.beam('champagne', ellipse(a, 1.135, skylight.eave - 0.33), seatA, 0.16, 0.22)
    }
    for (let k = 0; k < 8; k++) {
      const r = k / 8, next = (k + 1) / 8
      scene.face('glass', section(a, r), section(a, next), section(b, next), section(b, r))
      if (i % 2 === 0) {
        const [x, y, z] = section(a, r), [nx, ny, nz] = section(a, next)
        scene.beam('champagne', [x, y - 0.17, z], [nx, ny - 0.17, nz], 0.20, 0.24)
      }
      if (k === 3 || k === 6) {
        const [x, y, z] = section(a, r), [nx, ny, nz] = section(b, r)
        scene.beam('bronze', [x, y - 0.10, z], [nx, ny - 0.10, nz], 0.11)
      }
    }
  }
}

function addFrontages(scene: Build, connectedNexTech: boolean) {
  for (const store of storefronts) {
    if (connectedNexTech && store.id === 'nextech') {
      const clear = ceilingClearance[0]
      // Close the plenum above the real showroom fascia.
      scene.box('limestone', [store.entrance[0] - 0.20, (store.height + clear) / 2, store.entrance[1]],
        [0.24, clear - store.height, store.z[1] - store.z[0]])
      continue
    }
    const { x, z, height, entrance, width, faces } = store
    const side = faces !== 'south'
    const span = side ? z : x
    const portal = side ? entrance[0] : entrance[1]
    const face = portal + (faces === 'east' || faces === 'south' ? -0.19 : 0.19)
    const door = side ? entrance[1] : entrance[0]
    const from = side ? x[0] : z[0]
    const to = side ? x[1] : z[1]
    const rear = portal === from ? to : from
    const wall = (finish: Finish, start: number, end: number, across: number, y: number, h: number, d: number) => {
      const center = (start + end) / 2
      scene.box(finish, side ? [across, y, center] : [center, y, across],
        side ? [d, h, end - start] : [end - start, h, d])
    }
    wall('recess', span[0], span[1], rear, height / 2, height, 0.24)
    for (const end of span) {
      scene.box('ivory', side ? [(from + to) / 2, height / 2, end] : [end, height / 2, (from + to) / 2],
        side ? [to - from, height, 0.24] : [0.24, height, to - from])
    }
    const inward = Math.sign(rear - face)
    const doorHead = 2.48
    const displayHead = 3.38
    const setback = 0.80
    const fasciaY = displayHead + 0.43
    const jambA = door - width / 2, jambB = door + width / 2
    wall('recess', span[0], span[1], face + inward * 1.58, height / 2, height, 0.14)
    wall('bronze', span[0], span[1], face, fasciaY, 0.77, 0.26)
    wall('champagne', span[0], span[1], face, displayHead + 0.068, 0.045, 0.36)
    wall('limestone', span[0], span[1], face, (fasciaY + 0.385 + ceilingClearance[0]) / 2,
      ceilingClearance[0] - fasciaY - 0.385, 0.34)
    const pane = (a: number, b: number, y0: number, y1: number, across: number) => {
      const at = (along: number, y: number): Point => side ? [across, y, along] : [along, y, across]
      scene.face('glass', at(a, y0), at(b, y0), at(b, y1), at(a, y1))
    }
    for (const jamb of [jambA, jambB]) {
      wall('limestone', jamb - 0.12, jamb + 0.12, face + inward * setback / 2, displayHead / 2,
        displayHead, setback + 0.12)
      wall('champagne', jamb - 0.047, jamb + 0.047, face, displayHead / 2, displayHead, 0.16)
    }
    const doorFace = face + inward * setback
    wall('pearl', jambA, jambB, doorFace, displayHead - 0.055, 0.11, setback * 2)
    wall('bronze', jambA + 0.12, jambB - 0.12, doorFace, doorHead + 0.025, 0.05, 0.12)
    wall('showcaseWarm', jambA + 0.18, jambB - 0.18, doorFace + inward * 0.45, doorHead / 2, doorHead, 0.08)
    pane(jambA + 0.12, jambB - 0.12, 0.11, displayHead - 0.12, doorFace)
    wall('bronze', door - 0.030, door + 0.030, doorFace, doorHead / 2, doorHead, 0.085)
    for (const handle of [door - 0.12, door + 0.12]) {
      wall('champagne', handle - 0.020, handle + 0.020, doorFace - inward * 0.08, 1.11, 0.41, 0.045)
    }

    for (const [start, end] of [[span[0], jambA], [jambB, span[1]]]) {
      const count = Math.ceil((end - start) / 3.0)
      for (let i = 0; i < count; i++) {
        const a = start + (end - start) * i / count, b = start + (end - start) * (i + 1) / count
        wall('pearl', a, b, face + inward * 0.35, 0.18, 0.36, 0.82)
        wall(store.id === 'lumen-jewels' || store.id === 'aurel-atelier' ? 'showcaseWarm' : 'showcaseCool', a + 0.12, b - 0.12,
          face + inward * 1.19, 1.81, 2.73, 0.09)
        wall('champagne', a + 0.018, a + 0.073, face, displayHead / 2, displayHead, 0.135)
        wall('diffuser', a + 0.11, b - 0.11, face + inward * 0.41, displayHead - 0.105, 0.044, 0.105)
        pane(a + 0.08, b - 0.028, 0.36, displayHead, face)
      }
    }
  }
}

function addArrival(scene: Build, connectedPortal = false) {
  const { innerThreshold } = atriumLayout
  const [west, east] = arrival.x
  const depth = arrival.z[1] - arrival.z[0]
  const middle = (arrival.z[0] + arrival.z[1]) / 2
  const ceiling = ceilingClearance[0]
  // Raise the central ceiling tray above the side soffits. The dark line is
  // the recessed return, with diffuse light set behind its champagne edge.
  scene.box('pearl', [0, ceiling + 0.95, middle], [16.4, 0.32, depth])
  for (const sign of [-1, 1]) {
    scene.box('pearl', [sign * 10.1, ceiling + 0.22, middle], [3.8, 0.44, depth])
    scene.box('ivory', [sign * 8.22, ceiling + 0.54, middle], [0.16, 1.08, depth])
    scene.box('bronze', [sign * 8.06, ceiling + 0.04, middle], [0.31, 0.07, depth])
    scene.box('diffuser', [sign * 7.95, ceiling + 0.095, middle], [0.075, 0.04, depth - 0.32])
    for (const z of [28.7, 31.7, 34.7, 37.7]) {
      scene.box('limestone', [sign * 11.68, ceiling / 2, z], [0.64, ceiling, 0.42])
      scene.box('champagne', [sign * 11.32, 2.05, z], [0.075, 4.1, 0.09])
    }
  }
  for (const z of [28.25, 31.15, 34.05, 36.95, 39.7]) {
    scene.box('limestone', [0, ceiling + 0.69, z], [16.44, 0.22, 0.25])
    scene.box('champagne', [0, ceiling + 0.566, z], [16.44, 0.028, 0.09])
  }
  scene.box('bronze', [0, 5.94, 28.28], [3.42, 0.62, 0.37])
  if (connectedPortal) {
    // Open the Z = 40 portal cleanly into the Exterior vestibule while sealing flanking arrival walls flush.
    for (const sign of [-1, 1]) {
      scene.box('recess', [sign * 8.12, ceiling / 2, innerThreshold + 0.16], [7.76, ceiling, 0.32])
      scene.box('bronze', [sign * 4.12, 1.80, innerThreshold - 0.12], [0.24, 3.60, 0.24])
    }
    scene.box('recess', [0, 4.50, innerThreshold + 0.16], [8.48, 1.80, 0.32])
    scene.box('bronze', [0, 3.68, innerThreshold - 0.12], [8.48, 0.16, 0.24])
    scene.box('bronze', [0, 0.003, innerThreshold - 0.09], [8.24, 0.006, 0.18])
  } else {
    scene.box('recess', [0, ceiling / 2, innerThreshold + 0.16], [east - west, ceiling, 0.32])
    scene.box('bronze', [0, 1.82, innerThreshold - 0.025], [8.24, 3.68, 0.24])
    scene.box('infill', [0, 1.8, innerThreshold - 0.16], [8, 3.47, 0.04])
  }
  for (const sign of [-1, 1]) {
    const x = sign * (east + 0.22)
    scene.box('ivory', [x, ceiling / 2, middle], [0.44, ceiling, depth])
    scene.box('walnut', [sign * 11.985, 1.6, middle], [0.055, 2.68, depth - 0.4])
    scene.box('champagne', [sign * 11.97, 0.14, middle], [0.08, 0.28, depth])
    scene.box('paving', [sign * 8.2, 0.0024, 33.4], [3.2, 0.004, 12.7])
    scene.box('champagne', [sign * 6.58, 0.005, 33.4], [0.03, 0.003, 12.7])
    scene.box('bronze', [sign * 9.8, ceiling + 0.002, middle], [0.34, 0.018, depth - 0.9])
    scene.box('diffuser', [sign * 9.8, ceiling - 0.015, middle], [0.115, 0.018, depth - 1.05])
  }
}

function addGround(scene: Build, connectedPortal = false, connectedNexTech = false) {
  const width = building.x[1] - building.x[0], depth = building.z[1] - building.z[0]
  const wing = (width - 2 * concourse.x[1]) / 2
  const end = (depth - 2 * concourse.z[1]) / 2
  const wingDepth = connectedPortal ? depth - 5 : depth
  const wingCenterZ = connectedPortal ? -2.5 : 0
  const southEnd = connectedPortal ? end - 5 : end
  const southCenterZ = concourse.z[1] + southEnd / 2
  for (const sign of [-1, 1]) {
    if (sign === -1 && connectedNexTech) {
      const tenant = nexTechStorefront
      const west = building.x[0], east = concourse.x[0]
      const south = wingCenterZ + wingDepth / 2
      const paving = (x0: number, x1: number, z0: number, z1: number) =>
        scene.box('paving', [(x0 + x1) / 2, -0.26, (z0 + z1) / 2], [x1 - x0, 0.52, z1 - z0])
      paving(west, tenant.x[0], building.z[0], south)
      paving(tenant.x[0], east, building.z[0], tenant.z[0])
      paving(tenant.x[0], east, tenant.z[1], south)
    } else {
      scene.box('paving', [sign * (concourse.x[1] + wing / 2), -0.26, wingCenterZ], [wing, 0.52, wingDepth])
    }
  }
  scene.box('paving', [0, -0.26, -(concourse.z[1] + end / 2)], [2 * concourse.x[1], 0.52, end])
  // Split the south arrival wing cleanly around the 13.1 m arrival marble runner (X = +-6.55, Z = 27..40).
  for (const sign of [-1, 1]) {
    scene.box('paving', [sign * 18.275, -0.26, southCenterZ], [23.45, 0.52, southEnd])
  }
  if (!connectedPortal) {
    scene.box('paving', [0, -0.26, 42.5], [13.1, 0.52, 5])
  }
  // Signature ground-floor marble medallion, borders, and grout joints sit cleanly at Y = 0 in floorPattern.
  const clear = ceilingClearance[0]
  for (const sign of [-1, 1]) {
    for (const z of [-10, 10]) {
      scene.box('ivory', [sign * 30.2, clear / 2, z], [0.4, clear, 2])
    }
    scene.box('ivory', [sign * 24, clear / 2, -27.21], [12, clear, 0.42])
    scene.box('ivory', [sign * 21, clear / 2, 27.21], [18, clear, 0.42])
  }
  for (const side of [-1, 1]) {
    for (const z of [-15, 15]) {
      const x = side * 21.2
      // Tapered shafts land outside the opening and outside both escalator bays.
      const column = (finish: Finish, y: number, diameter: number, height: number) =>
        scene.instance('column', finish, [x, y, z], [diameter, height, diameter])
      column('limestone', 0.13, 1.50, 0.26)
      column('bronze', 0.035, 1.56, 0.07)
      column('champagne', 0.28, 1.36, 0.045)
      column('pearl', 12.31, 1.25, 23.94)
      for (const y of [...building.levels.slice(1), building.roof]) {
        column('champagne', y - 0.48, 1.32, 0.085)
        column('ivory', y - 0.25, 1.62, 0.36)
      }
    }
  }

  for (const { x, z } of transport.escalators) {
    scene.box('paving', [(x[0] + x[1]) / 2, 0.004, 0], [x[1] - x[0], 0.006, z[1] - z[0]])
  }

  // The core landing is 5 m deep. Closed wall panels sit beyond it at the
  // reserved lift/stair positions, with no functional vertical transport.
  for (const [index, core] of transport.cores.entries()) {
    const sign = index === 0 ? -1 : 1
    const lift = transport.lifts[index], stair = transport.stairs[index]
    const landingEnd = stair.x[index === 0 ? 1 : 0]
    for (const z of core.z) scene.box('ivory', [sign * 38.5, 2.7, z], [17, 5.4, 0.35])
    scene.box('bronze', [landingEnd + sign * 0.16, 2.7, 0], [0.32, 5.4, 18])
    for (const room of [lift, stair]) {
      const z = (room.z[0] + room.z[1]) / 2
      scene.box('champagne', [landingEnd - sign * 0.03, 1.62, z], [0.16, 3.24, 3.55])
      scene.box('infill', [landingEnd - sign * 0.12, 1.57, z], [0.035, 3.04, 3.31])
    }
  }
}

export type AtriumBuildOptions = {
  shared?: ReturnType<typeof buildExterior>['shared']
  lightingData?: Uint8Array<ArrayBuffer>
  connectedPortal?: boolean
  connectedNexTech?: boolean
  onResourcesReady?: () => void
  reflectionOptions?: FloorReflectionOptions
}

export function buildAtrium(
  anisotropy = 1,
  onReady: () => void = () => {},
  options: AtriumBuildOptions = {},
) {
  const connected = options.connectedPortal === true
  let disposed = false
  let resourcesReadyFired = false
  const settled = { materials: false, furniture: false, landscaping: false }
  const markSettled = (track: keyof typeof settled) => {
    if (disposed) return
    settled[track] = true
    if (!resourcesReadyFired && settled.materials && settled.furniture && settled.landscaping) {
      resourcesReadyFired = true
      options.onResourcesReady?.()
    }
  }
  const scene = createBatches(anisotropy, onReady, markSettled, options)
  addGround(scene, connected, options.connectedNexTech)
  addArrival(scene, connected)
  addFrontages(scene, options.connectedNexTech === true)
  building.levels.forEach((level, index) => {
    if (index > 0) addBalcony(scene, level, index)
  })
  if (connected) scene.separateLantern()
  addSkylight(scene, connected)
  scene.finish()
  const releaseTextures = scene.loadMaterials(anisotropy, () => {
    onReady()
    markSettled('materials')
  })
  return {
    group: scene.group,
    lantern: scene.lantern,
    markReflectionDirty: scene.markReflectionDirty,
    updateFountain: scene.updateFountain,
    dispose: () => {
      disposed = true
      releaseTextures()
      scene.dispose()
    },
  }
}
