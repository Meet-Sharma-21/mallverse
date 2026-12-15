import {
  BoxGeometry, Color, CylinderGeometry, Group, IcosahedronGeometry, InstancedMesh, Matrix4, MeshStandardMaterial,
  Quaternion, Vector3, type BufferGeometry,
} from 'three'
import type { PlanBounds } from './layout'
import { backgroundBuildings, streetGuide, streets } from './surroundingsLayout'
import type { Point } from './surfaces'

type Surface = 'hardscape' | 'road' | 'light'
type Shape = 'box' | 'post' | 'plant'

const colour = {
  asphalt: '#404347', concrete: '#a8a497', kerb: '#c9c2b0', joint: '#8e897f',
  white: '#e1dfd3', amber: '#d7ad60', stop: '#575963', grass: '#6d775a',
  hedge: '#536348', leaf: '#697958', pole: '#5f5645', shade: '#4c514e', lamp: '#ffe8bd',
}
const buildings = [
  { base: '#757c7b', frame: '#a6a69a', glass: '#536e76' },
  { base: '#777e84', frame: '#a1abae', glass: '#5b7783' },
  { base: '#827c72', frame: '#b3a58d', glass: '#6c7b7c' },
]

type Fixture = { matrix: Matrix4; colour: string }
type Batch = { shape: Shape; surface: Surface; fixtures: Fixture[] }

/** The street has no simulation. Static surroundings use compact instance
 * batches, with their own resources and no player or camera boundary entries. */
export function buildSurroundings() {
  const group = new Group()
  group.name = 'Mall surroundings'
  const batches = new Map<string, Batch>()
  function instance(shape: Shape, surface: Surface, colour: string, matrix: Matrix4) {
    const key = `${shape} ${surface}`
    let batch = batches.get(key)
    if (!batch) {
      batch = { shape, surface, fixtures: [] }
      batches.set(key, batch)
    }
    batch.fixtures.push({ matrix, colour })
  }

  function box(tint: string, position: Point, scale: Point, surface: Surface = 'hardscape', yaw = 0) {
    instance('box', surface, tint, new Matrix4().makeRotationY(yaw)
      .scale(new Vector3(...scale)).setPosition(...position))
  }

  function slab(tint: string, { x: [left, right], z: [near, far] }: PlanBounds, top: number,
    depth: number, surface: Surface = 'hardscape',
  ) {
    box(tint, [(left + right) / 2, top - depth / 2, (near + far) / 2],
      [right - left, depth, far - near], surface)
  }

  function post(tint: string, from: Point, to: Point, diameter: number) {
    const start = new Vector3(...from), end = new Vector3(...to)
    const axis = end.clone().sub(start)
    const length = axis.length()
    const rotation = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), axis.normalize())
    instance('post', 'hardscape', tint, new Matrix4().compose(start.lerp(end, 0.5),
      rotation, new Vector3(diameter, length, diameter)))
  }

  const { mallEdge, mallFront, frontLanes, roadLevel, lane, returnInner, returnStart, streetEnd,
    sidewalk, stop, parking } = streets
  const { roads, farCurb, dropOffCurb } = streetGuide()
  const pavement = -0.015
  const paint = roadLevel + 0.004
  for (const bounds of roads) slab(colour.asphalt, bounds, roadLevel, 0.08, 'road')

  function stripe(tint: string, x: number, z: number, width: number, depth: number, yaw = 0) {
    box(tint, [x, paint, z], [width, 0.003, depth], 'hardscape', yaw)
  }
  function kerb(x: number, z: number, width: number, depth: number) {
    box(colour.kerb, [x, -0.06, z], [width, 0.16, depth])
  }
  function crossing(x: number, north: number, south: number) {
    for (let z = north + 0.33; z < south - 0.22; z += 0.76) stripe(colour.white, x, z, 4.2, 0.39)
  }
  function ramp(startZ: number, endZ: number, startY: number, endY: number) {
    const length = endZ - startZ
    const rise = endY - startY
    const angle = -Math.atan2(rise, length)
    const matrix = new Matrix4().makeRotationX(angle).scale(new Vector3(4.5, 0.04, Math.hypot(length, rise)))
    matrix.setPosition(0, (startY + endY) / 2 - 0.02 * Math.cos(angle),
      (startZ + endZ) / 2 - 0.02 * Math.sin(angle))
    instance('box', 'hardscape', colour.concrete, matrix)
  }
  function paintText(word: string, x: number, z: number, scale = 1) {
    const glyphs: Record<string, string> = {
      A: '00 05 35 30|02 32', D: '00 05 25 34 31 20 00', F: '00 05 35|03 23',
      G: '34 25 15 04 01 10 20 31 33 23', I: '05 35|15 10|00 30', K: '05 00|03 35|13 30',
      N: '00 05 30 35', O: '10 01 04 15 25 34 31 20 10', P: '00 05 35 32 02',
      R: '00 05 35 32 02|12 30', '-': '02 32',
    }
    const unit = 0.19 * scale
    for (const [i, char] of [...word].entries()) {
      for (const path of glyphs[char]?.split('|') ?? []) {
        const points = path.split(' ')
        for (let j = 1; j < points.length; j++) {
          const [a, b] = points.slice(j - 1, j + 1).map(p => [
            x + (5 * (i - (word.length - 1) / 2) + Number(p[0]) - 1.5) * unit,
            z - (Number(p[1]) - 2.5) * unit,
          ])
          // The legends read from the south, in the arriving vehicle direction.
          stripe(colour.white, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2,
            Math.hypot(b[0] - a[0], b[1] - a[1]), 0.088 * scale, -Math.atan2(b[1] - a[1], b[0] - a[0]))
        }
      }
    }
  }

  // Flush continuation at the plaza edge, then a dropped kerb at the lay-by.
  const rampLength = 0.95
  for (const bounds of [
    { x: [-returnInner, -2.25], z: [mallFront, dropOffCurb] },
    { x: [2.25, returnInner], z: [mallFront, dropOffCurb] },
    { x: [-2.25, 2.25], z: [mallFront, dropOffCurb - rampLength] },
  ] as const) slab(colour.concrete, bounds, pavement, 0.08)
  ramp(dropOffCurb - rampLength, dropOffCurb, pavement, roadLevel)
  ramp(farCurb, farCurb + rampLength, roadLevel, pavement)
  slab(colour.concrete, { x: [-returnInner, returnInner], z: [returnStart, returnStart + 3] }, pavement, 0.1)
  for (const side of [-1, 1]) {
    const x = side > 0 ? [mallEdge, returnInner] as const : [-returnInner, -mallEdge] as const
    slab(colour.concrete, { x, z: [returnStart + 3, mallFront] }, pavement, 0.10)
    kerb(side * (returnInner - 0.09), (returnStart + mallFront) / 2, 0.18, mallFront - returnStart)
    const outer = returnInner + 2 * lane
    const outerWalk = side > 0 ? [outer, outer + 3.6] as const : [-outer - 3.6, -outer] as const
    slab(colour.concrete, { x: outerWalk, z: [returnStart - 2 * lane, frontLanes] }, pavement, 0.13)
    kerb(side * (outer + 0.09), (returnStart - 2 * lane + frontLanes) / 2, 0.18,
      frontLanes - returnStart + 2 * lane)
    for (let z = returnStart + 6; z < frontLanes - 5; z += 6) {
      stripe(colour.white, side * (returnInner + lane), z, 0.12, 2.7)
    }
  }

  // Separate the lay-by from the boulevard with a short refuge island. At
  // both ends the access surface widens and joins the through lane.
  slab(colour.asphalt, { x: [-returnInner, returnInner], z: [dropOffCurb, frontLanes] },
    roadLevel, 0.08, 'road')
  const refugeNear = dropOffCurb + stop.depth
  for (const side of [-1, 1]) {
    const refuge: PlanBounds = {
      x: side < 0 ? [-52, -2.5] : [2.5, 52], z: [refugeNear, frontLanes],
    }
    slab(colour.kerb, refuge, -0.035, 0.16)
    slab(colour.grass, { x: [refuge.x[0] + 0.24, refuge.x[1] - 0.24],
      z: [refugeNear + 0.22, frontLanes - 0.22] }, -0.029, 0.025)
    kerb(side * ((returnInner + 2.25) / 2), dropOffCurb - 0.085, returnInner - 2.25, 0.17)
  }
  ramp(refugeNear, refugeNear + 0.43, roadLevel, -0.07)
  slab(colour.concrete, { x: [-2.25, 2.25], z: [refugeNear + 0.43, frontLanes - 0.43] }, -0.07, 0.08)
  ramp(frontLanes - 0.43, frontLanes, -0.07, roadLevel)
  for (const [left, right] of stop.x) {
    slab(colour.stop, { x: [left, right], z: [dropOffCurb + 0.17, refugeNear - 0.14] },
      roadLevel + 0.001, 0.035, 'road')
    for (let x = left + 0.75; x < right; x += 2) {
      stripe(colour.amber, x, refugeNear - 0.18, 1.2, 0.12)
    }
    stripe(colour.amber, left, dropOffCurb + 1.72, 0.12, 3.05)
    stripe(colour.amber, right, dropOffCurb + 1.72, 0.12, 3.05)
    paintText('DROP-OFF', (left + right) / 2, dropOffCurb + 1.75, 1.15)
  }
  crossing(0, dropOffCurb, refugeNear)
  crossing(0, frontLanes, farCurb)
  for (let x = -streetEnd + 4; x < streetEnd - 3; x += 7) {
    if (Math.abs(x) > 5 && Math.abs(Math.abs(x) - returnInner - lane) > 5.5) {
      stripe(colour.white, x, frontLanes + lane, 3.3, 0.13)
    }
  }
  for (let x = -returnInner + 4; x < returnInner; x += 7) {
    stripe(colour.white, x, returnStart - lane, 3.1, 0.13)
  }
  for (const side of [-1, 1]) {
    stripe(colour.white, side * (returnInner + lane), frontLanes - 0.55, 6, 0.21)
    for (const z of [dropOffCurb - rampLength - 0.23, farCurb + rampLength + 0.23]) {
      box(colour.amber, [side * 1.03, z < dropOffCurb ? pavement + 0.007 : pavement + 0.004, z],
        [1.98, 0.008, 0.43])
    }
  }
  for (let x = -returnInner + 3; x <= returnInner - 3; x += 3) {
    if (Math.abs(x) < 2.26) continue
    box(colour.joint, [x, pavement + 0.002, mallFront + sidewalk / 2], [0.018, 0.003, sidewalk - 0.01])
  }

  // Parking courts have 2.65 x 5.2 m spaces and a 6.5 m shared manoeuvring aisle.
  const southWalk = farCurb + 3.3
  const parkingSouth = parking.north + 2 * parking.depth + parking.aisle
  const aisles = [-56, 56]
  const walkGaps = [-streetEnd, aisles[0] - 3.5, aisles[0] + 3.5, -2.25, 2.25, aisles[1] - 3.5,
    aisles[1] + 3.5, streetEnd]
  for (let i = 0; i < walkGaps.length; i += 2) {
    const left = walkGaps[i], right = walkGaps[i + 1]
    slab(colour.concrete, { x: [left, right], z: [farCurb, southWalk] }, pavement, 0.13)
    // Raised edging stops at the crossing and both parking driveways.
    for (const range of [[left, Math.min(-2.25, right)], [Math.max(2.25, left), right]]) {
      if (range[1] > range[0]) kerb((range[0] + range[1]) / 2, farCurb + 0.09, range[1] - range[0], 0.18)
    }
    slab(colour.grass, { x: [left, right], z: [southWalk, parking.north] }, -0.075, 0.14)
  }
  slab(colour.concrete, { x: [-2.25, 2.25], z: [farCurb + rampLength, parkingSouth] }, pavement, 0.13)
  for (const [index, [left, right]] of parking.x.entries()) {
    const aisle = aisles[index]
    const entranceZ = parking.north + parking.depth + parking.aisle
    slab(colour.asphalt, { x: [aisle - 3.5, aisle + 3.5], z: [farCurb, entranceZ] },
      roadLevel, 0.08, 'road')
    slab(colour.asphalt, { x: [left, right], z: [parking.north, parkingSouth] },
      roadLevel, 0.08, 'road')
    const join: PlanBounds = { x: index === 0 ? [aisle + 3.5, left] : [right, aisle - 3.5],
      z: [parking.north + parking.depth, entranceZ] }
    slab(colour.asphalt, join, roadLevel, 0.08, 'road')
    for (let x = left + 1; x < right - 0.35; x += parking.bay) {
      for (const z of [parking.north + parking.depth / 2, parkingSouth - parking.depth / 2]) {
        stripe(colour.white, x, z, 0.095, parking.depth - 0.4)
        box(colour.kerb, [x + parking.bay / 2, roadLevel + 0.04,
          z + (z < entranceZ ? -1.98 : 1.98)], [1.52, 0.08, 0.15])
      }
    }
    stripe(colour.white, (left + right) / 2, parking.north + 0.19, right - left - 1.4, 0.11)
    stripe(colour.white, (left + right) / 2, parkingSouth - 0.19, right - left - 1.4, 0.11)
    paintText('PARKING', (left + right) / 2, parking.north + parking.depth + parking.aisle / 2)
  }
  slab(colour.grass, { x: [-57, 57], z: [parkingSouth, parkingSouth + 4.5] }, -0.08, 0.13)
  slab(colour.concrete, { x: [-13, 13], z: [parking.north, parkingSouth] }, -0.02, 0.10)

  function lamp(x: number, z: number, direction: number, height = 6.3, facesSideStreet = false) {
    const arm = (reach: number, y: number): Point => facesSideStreet
      ? [x + reach * direction, y, z] : [x, y, z + reach * direction]
    const yaw = facesSideStreet ? Math.PI / 2 : 0
    post(colour.kerb, [x, pavement, z], [x, 0.13, z], 0.36)
    post(colour.pole, [x, 0.11, z], [x, 0.68, z], 0.19)
    post(colour.pole, [x, 0.6, z], [x, height, z], 0.116)
    post(colour.pole, [x, height - 0.25, z], arm(0.54, height + 0.08), 0.10)
    post(colour.pole, arm(0.54, height + 0.08), arm(1.03, height + 0.13), 0.085)
    box(colour.shade, arm(1.14, height + 0.13), [0.36, 0.12, 0.63], 'hardscape', yaw)
    box(colour.lamp, arm(1.16, height + 0.064), [0.23, 0.016, 0.43], 'light', yaw)
  }
  for (const x of [-64, -43, -22, 22, 43, 64]) lamp(x, farCurb + 1.03, -1)
  for (const x of [-47, -17, 17, 47]) lamp(x, parkingSouth + 1.4, -1, 5.1)
  for (const side of [-1, 1]) {
    for (const z of [-36, -11, 14, 39, 64]) lamp(side * (returnInner + 2 * lane + 1.05), z, -side, 6.3, true)
  }

  function plantStrip(left: number, right: number, z: number) {
    for (let x = left; x <= right; x += 2.65) {
      const width = 1.24 + Math.sin(x * 0.45) * 0.23
      for (const offset of [-0.59, 0.59]) {
        instance('plant', 'hardscape', offset < 0 ? colour.hedge : colour.leaf,
          new Matrix4().makeRotationY(x).scale(new Vector3(width, 0.42 + 0.10 * Math.cos(x), 0.60))
            .setPosition(x + offset, 0.23, z + 0.23 * Math.sin(x * 0.19 + offset)))
      }
    }
  }
  plantStrip(-49, -7, refugeNear + (frontLanes - refugeNear) / 2)
  plantStrip(7, 49, refugeNear + (frontLanes - refugeNear) / 2)
  plantStrip(-46, 46, parkingSouth + 2.6)
  for (const [x0, x1] of [[-101, -61], [-50, -4], [4, 50], [61, 101]]) {
    plantStrip(x0, x1, southWalk + 3.3)
  }

  for (const building of backgroundBuildings) {
    const { x, z, width, depth, floors, style } = building
    const palette = buildings[style]
    const height = 4.2 + floors * 3.35
    slab(colour.concrete, { x: [x - width / 2 - 3.1, x + width / 2 + 3.1],
      z: [z - depth / 2 - 3.1, z + depth / 2 + 3.1] }, -0.08, 0.15)
    box(palette.base, [x, 2.1, z], [width + 1.1, 4.2, depth + 1.5])
    box(palette.frame, [x, (height + 4.2) / 2, z], [width, height - 4.2, depth])
    box(palette.base, [x, height + 0.22, z], [width + 0.40, 0.5, depth + 0.40])
    box(palette.base, [x + width * 0.11, height + 1.25, z - depth * 0.14], [width * 0.36, 2, depth * 0.32])
    // The far skyline uses fewer broad window ribbons. Roof plant and the
    // staggered heights read from Overview without thousands of window meshes.
    const near = Math.abs(x) < 140 && z > -140
    for (let floor = 0; floor < floors; floor += near ? 1 : 2) {
      const y = 5.8 + floor * 3.35
      for (const side of [-1, 1]) {
        box(palette.glass, [x, y, z + side * (depth / 2 + 0.02)], [width - 1.6, 2.15, 0.045])
        box(palette.glass, [x + side * (width / 2 + 0.02), y, z], [0.045, 2.15, depth - 1.6])
      }
    }
    if (near) {
      const heightAboveBase = height - 4.4
      for (const side of [-1, 1]) {
        for (let offset = -width / 2 + 2.6; offset < width / 2 - 1.5; offset += style === 1 ? 2.8 : 4.0) {
          box(palette.frame, [x + offset, 4.2 + heightAboveBase / 2, z + side * (depth / 2 + 0.055)],
            [0.13, heightAboveBase, 0.15])
        }
      }
    }
  }

  const geometries: Record<Shape, BufferGeometry> = {
    box: new BoxGeometry(), post: new CylinderGeometry(0.43, 0.5, 1, 8), plant: new IcosahedronGeometry(0.78, 1),
  }
  const materials: Record<Surface, MeshStandardMaterial> = {
    hardscape: new MeshStandardMaterial({ roughness: 0.84 }),
    road: new MeshStandardMaterial({ roughness: 0.96 }),
    light: new MeshStandardMaterial({ emissive: '#ffecd6', emissiveIntensity: 0.65, roughness: 0.32 }),
  }
  materials.road.onBeforeCompile = shader => {
    shader.vertexShader = 'varying vec2 vStreet;\n' + shader.vertexShader.replace('#include <begin_vertex>',
      '#include <begin_vertex>\nvStreet = (instanceMatrix * vec4(position, 1.0)).xz;')
    shader.fragmentShader = `
      varying vec2 vStreet;
      float streetHash(vec2 p) {
        vec3 p3 = fract(vec3(p.xyx) * 0.1031);
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.x + p3.y) * p3.z);
      }
      float streetNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = smoothstep(0.0, 1.0, fract(p));
        return mix(mix(streetHash(i), streetHash(i + vec2(1.0, 0.0)), f.x),
          mix(streetHash(i + vec2(0.0, 1.0)), streetHash(i + 1.0), f.x), f.y);
      }
    ` + shader.fragmentShader.replace('#include <color_fragment>', `
      #include <color_fragment>
      float pixel = max(length(dFdx(vStreet)), length(dFdy(vStreet)));
      float grain = (streetNoise(vStreet * 45.0) - 0.5) * (1.0 - smoothstep(0.008, 0.042, pixel));
      float weather = streetNoise(vStreet * 0.33) - 0.5;
      diffuseColor.rgb *= 1.0 + grain * 0.36 + weather * 0.14;
    `)
  }

  const meshes: InstancedMesh[] = []
  for (const { shape, surface, fixtures } of batches.values()) {
    const mesh = new InstancedMesh(geometries[shape], materials[surface], fixtures.length)
    mesh.name = `Street ${shape} ${surface}`
    for (const [i, fixture] of fixtures.entries()) {
      mesh.setMatrixAt(i, fixture.matrix)
      mesh.setColorAt(i, new Color(fixture.colour))
    }
    // Keep the mall's existing shadow pass focused on the playable site.
    mesh.receiveShadow = shape === 'box' && surface !== 'light'
    mesh.computeBoundingSphere()
    group.add(mesh)
    meshes.push(mesh)
  }
  return {
    group,
    dispose() {
      group.removeFromParent()
      for (const mesh of meshes) mesh.dispose()
      for (const geometry of Object.values(geometries)) geometry.dispose()
      for (const material of Object.values(materials)) material.dispose()
    },
  }
}
