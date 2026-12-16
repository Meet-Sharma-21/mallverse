import {
  BoxGeometry, CylinderGeometry, DoubleSide, FrontSide, Group, InstancedMesh, Matrix4, Mesh,
  MeshStandardMaterial, Quaternion, Vector3, Float32BufferAttribute, BufferGeometry,
} from 'three'
import { atriumLayout, storefronts, transport } from './layout'

type Point = readonly [number, number, number]
type Finish = keyof typeof palette
type Shape = 'box' | 'column'
type Build = ReturnType<typeof createBatches>

const palette = {
  ivory: { color: '#dfd6c8', roughness: 0.76 },
  paving: { color: '#bcb1a1', roughness: 0.78 },
  pearl: { color: '#f3ede4', roughness: 0.7 },
  champagne: { color: '#bd9e75', metalness: 0.16, roughness: 0.34 },
  bronze: { color: '#594f48', metalness: 0.22, roughness: 0.58 },
  recess: { color: '#353938', roughness: 0.87 },
  infill: { color: '#827f72', roughness: 0.63 },
  limestone: { color: '#c9bba6', roughness: 0.86 },
  walnut: { color: '#956f50', roughness: 0.66 },
  glass: { color: '#bccfca', opacity: 0.16, transparent: true, depthWrite: false, forceSinglePass: true },
  diffuser: { color: '#ffeed1', emissive: '#ffdcad', emissiveIntensity: 0.62, roughness: 0.75 },
} as const

function createBatches() {
  const group = new Group()
  group.name = 'Grand Atrium architecture'
  const geometry = { box: new BoxGeometry(), column: new CylinderGeometry(0.46, 0.5, 1, 20) }
  const materials = new Map<Finish, MeshStandardMaterial>()
  const instances = new Map<string, { shape: Shape; finish: Finish; transforms: Matrix4[] }>()
  const surfaces = new Map<Finish, number[]>()
  const owned = new Set<BufferGeometry>(Object.values(geometry))
  const meshes: InstancedMesh[] = []

  function material(finish: Finish) {
    let existing = materials.get(finish)
    if (!existing) {
      existing = new MeshStandardMaterial({ ...palette[finish], side: finish === 'glass' ? DoubleSide : FrontSide })
      if (finish === 'glass') {
        // Broad, low-contrast sky and ceiling reflections. The shell needs
        // neither transmission passes nor a live environment capture.
        existing.onBeforeCompile = shader => {
          shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
            vec3 sight = normalize(vViewPosition);
            vec3 reflected = inverseTransformDirection(reflect(-sight, normal), viewMatrix);
            float fresnel = pow(1.0 - clamp(dot(normal, sight), 0.0, 1.0), 4.0);
            float ceiling = smoothstep(-0.23, 0.24, reflected.y);
            outgoingLight = mix(outgoingLight, mix(vec3(0.24, 0.28, 0.27),
              vec3(0.94, 0.91, 0.81), ceiling), 0.55);
            diffuseColor.a += fresnel * 0.34;
            #include <opaque_fragment>
          `)
        }
      }
      if (finish === 'ivory' || finish === 'paving') {
        existing.onBeforeCompile = shader => {
          shader.vertexShader = 'varying vec3 vAtriumStone;\n' + shader.vertexShader.replace('#include <begin_vertex>', `
            #include <begin_vertex>
            vec4 samplePoint = vec4(position, 1.0);
            #ifdef USE_INSTANCING
              samplePoint = instanceMatrix * samplePoint;
            #endif
            vAtriumStone = (modelMatrix * samplePoint).xyz;
          `)
          shader.fragmentShader = 'varying vec3 vAtriumStone;\n' + shader.fragmentShader.replace('#include <color_fragment>', `
            #include <color_fragment>
            vec2 p = vAtriumStone.xz;
            float mineral = sin(dot(p, vec2(1.36, 1.84)) + sin(p.x * 0.91))
              * sin(dot(p, vec2(-0.73, 2.07)));
            float grain = sin(p.x * 37.1 + sin(p.y * 41.7)) * sin(p.y * 39.3 + p.x * 15.7);
            grain *= 1.0 - smoothstep(0.012, 0.042, max(length(dFdx(p)), length(dFdy(p))));
            float horizontal = smoothstep(0.55, 0.95, abs(normalize(cross(dFdx(vAtriumStone), dFdy(vAtriumStone))).y));
            diffuseColor.rgb *= 1.0 + horizontal * (mineral * 0.024 + grain * 0.012);
          `)
        }
      }
      materials.set(finish, existing)
    }
    return existing
  }

  function instance(shape: Shape, finish: Finish, at: Point, size: Point, rotation = new Quaternion()) {
    const key = `${finish} ${shape}`
    let batch = instances.get(key)
    if (!batch) {
      batch = { shape, finish, transforms: [] }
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
    group, instance, beam,
    box: (finish: Finish, at: Point, size: Point) => instance('box', finish, at, size),
    face(finish: Finish, a: Point, b: Point, c: Point, d: Point) {
      let vertices = surfaces.get(finish)
      if (!vertices) {
        vertices = []
        surfaces.set(finish, vertices)
      }
      vertices.push(...a, ...b, ...d, ...b, ...c, ...d)
    },
    finish() {
      for (const [key, { shape, finish, transforms }] of instances) {
        const mesh = new InstancedMesh(geometry[shape], material(finish), transforms.length)
        transforms.forEach((transform, index) => mesh.setMatrixAt(index, transform))
        mesh.computeBoundingSphere()
        mesh.name = key
        mesh.castShadow = shape === 'column'
        mesh.receiveShadow = finish !== 'diffuser' && finish !== 'glass'
        meshes.push(mesh)
        group.add(mesh)
      }
      for (const [finish, vertices] of surfaces) {
        const meshGeometry = new BufferGeometry()
        meshGeometry.setAttribute('position', new Float32BufferAttribute(vertices, 3))
        meshGeometry.computeVertexNormals()
        owned.add(meshGeometry)
        const mesh = new Mesh(meshGeometry, material(finish))
        mesh.name = `${finish} architectural surfaces`
        mesh.receiveShadow = finish !== 'diffuser' && finish !== 'glass'
        group.add(mesh)
      }
    },
    dispose() {
      for (const mesh of meshes) mesh.dispose()
      for (const resource of owned) resource.dispose()
      for (const resource of materials.values()) resource.dispose()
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
  low.forEach((point, i) => {
    const next = (i + 1) % low.length
    if (downward) scene.face(finish, point, high[i], high[next], low[next])
    else scene.face(finish, point, low[next], high[next], high[i])
  })
}

function addBalcony(scene: Build, level: number, index: number) {
  const deckY = level - slab / 2
  const soffit = building.levels[index - 1] + ceilingClearance[index - 1]
  const sideWidth = concourse.x[1] - halfX
  const endDepth = concourse.z[1] - halfZ
  for (const side of [-1, 1]) {
    scene.box('ivory', [side * (halfX + sideWidth / 2), deckY, 0], [sideWidth, slab, 2 * halfZ])
    scene.box('ivory', [0, deckY, side * (halfZ + endDepth / 2)], [2 * concourse.x[1], slab, endDepth])
    // Finish the rear of the visual shell all the way to the next deck or roof.
    const upperY = building.levels[index + 1] ?? building.roof
    const height = upperY - level
    if (index === 1) {
      // Close the ground ceiling plenum behind the recessed edge detail.
      const plenum = level - soffit
      scene.box('ivory', [side * (concourse.x[1] + 0.22), soffit + plenum / 2, 0], [0.44, plenum, 54])
      scene.box('ivory', [0, soffit + plenum / 2, side * (concourse.z[1] + 0.22)], [60, plenum, 0.44])
    }
    scene.box('ivory', [side * (concourse.x[1] + 0.32), level + height / 2, 0], [0.40, height, 54])
    scene.box('ivory', [0, level + height / 2, side * (concourse.z[1] + 0.32)], [60, height, 0.40])
    const shop = (finish: Finish, along: number, offset: number, y: number, w: number, h: number, d: number) => {
      scene.box(finish, [side * (concourse.x[1] + offset), level + y, along], [d, h, w])
      scene.box(finish, [along, level + y, side * (concourse.z[1] + offset)], [w, h, d])
    }
    for (const [bay, coordinate] of [-20, -12, -4, 4, 12, 20].entries()) {
      shop('limestone', coordinate, 0.38, 2.15, 7.5, 4.28, 0.69)
      shop(bay % 2 ? 'walnut' : 'infill', coordinate, 0.019, 1.70, 6.4, 3.16, 0.028)
      shop('bronze', coordinate, 0.08, 3.69, 6.4, 0.64, 0.15)
      shop('champagne', coordinate, 0.09, 3.34, 6.4, 0.036, 0.16)
      shop('pearl', coordinate, 0.10, 0.13, 6.4, 0.26, 0.16)
      for (const offset of [-3.2, -1.43, 1.43, 3.2]) {
        shop('champagne', coordinate + offset, 0.032, 1.74, 0.054, 3.16, 0.064)
      }
      shop('bronze', coordinate, 0.02, 2.58, 2.9, 0.045, 0.04)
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

function addSkylight(scene: Build) {
  const { roof } = building
  const soffit = building.levels[3] + ceilingClearance[3]
  const coffer = roundedEdge(0.95, soffit)
  const perimeter = coffer.map(([x, y, z]): Point =>
    [x < 0 ? -concourse.x[1] : concourse.x[1], y, z < 0 ? -concourse.z[1] : concourse.z[1]])
  bendBand(scene, 'pearl', perimeter, coffer, true)
  bendBand(scene, 'ivory', coffer, roundedEdge(0.5, roof))
  bendBand(scene, 'diffuser', roundedEdge(0.96, soffit - 0.003), roundedEdge(1.03, soffit - 0.003), true)
  const segments = 48
  const ellipse = (a: number, t: number, y: number): Point =>
    [skylight.x[1] * t * Math.cos(a), y, skylight.z[1] * t * Math.sin(a)]
  const section = (a: number, r: number) => ellipse(a, r, skylight.crest - (skylight.crest - skylight.eave) * r * r)
  for (let i = 0; i < segments; i++) {
    const a = i * 2 * Math.PI / segments, b = (i + 1) * 2 * Math.PI / segments
    const rim = (angle: number) => ellipse(angle, 1 / Math.max(Math.abs(Math.cos(angle)), Math.abs(Math.sin(angle))), roof)
    const stretch = ([x, y, z]: Point): Point => [x * concourse.x[1] / halfX, y, z * concourse.z[1] / halfZ]
    const roofA = stretch(rim(a)), roofB = stretch(rim(b))
    scene.face('ivory', roofA, roofB, ellipse(b, 1.16, roof), ellipse(a, 1.16, roof))
    scene.face('pearl', ellipse(a, 1.16, roof), ellipse(b, 1.16, roof), ellipse(b, 1.14, skylight.eave), ellipse(a, 1.14, skylight.eave))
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

function addFrontages(scene: Build) {
  for (const store of storefronts) {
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
    wall('infill', jambA + 0.18, jambB - 0.18, doorFace + inward * 0.45, doorHead / 2, doorHead, 0.08)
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
        wall(store.id === 'lumen-jewels' ? 'walnut' : 'limestone', a + 0.12, b - 0.12,
          face + inward * 1.19, 1.81, 2.73, 0.09)
        wall('champagne', a + 0.018, a + 0.073, face, displayHead / 2, displayHead, 0.135)
        wall('diffuser', a + 0.11, b - 0.11, face + inward * 0.41, displayHead - 0.105, 0.044, 0.105)
        pane(a + 0.08, b - 0.028, 0.36, displayHead, face)
      }
    }
  }
}

function addArrival(scene: Build) {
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
  scene.box('recess', [0, ceiling / 2, innerThreshold + 0.16], [east - west, ceiling, 0.32])
  scene.box('bronze', [0, 1.82, innerThreshold - 0.025], [8.24, 3.68, 0.24])
  scene.box('infill', [0, 1.8, innerThreshold - 0.16], [8, 3.47, 0.04])
  for (const sign of [-1, 1]) {
    const x = sign * (east + 0.22)
    scene.box('ivory', [x, ceiling / 2, middle], [0.44, ceiling, depth])
    scene.box('walnut', [sign * 11.985, 1.6, middle], [0.055, 2.68, depth - 0.4])
    scene.box('champagne', [sign * 11.97, 0.14, middle], [0.08, 0.28, depth])
    scene.box('paving', [sign * 8.2, 0.0024, 29.5], [3.2, 0.004, 20.5])
    scene.box('champagne', [sign * 6.58, 0.005, 29.5], [0.03, 0.003, 20.5])
    scene.box('bronze', [sign * 9.8, ceiling + 0.002, middle], [0.34, 0.018, depth - 0.9])
    scene.box('diffuser', [sign * 9.8, ceiling - 0.015, middle], [0.115, 0.018, depth - 1.05])
  }
}

function addGround(scene: Build) {
  const width = building.x[1] - building.x[0], depth = building.z[1] - building.z[0]
  const wing = (width - 2 * concourse.x[1]) / 2
  const end = (depth - 2 * concourse.z[1]) / 2
  for (const sign of [-1, 1]) {
    scene.box('paving', [sign * (concourse.x[1] + wing / 2), -0.26, 0], [wing, 0.52, depth])
    scene.box('paving', [0, -0.26, sign * (concourse.z[1] + end / 2)], [2 * concourse.x[1], 0.52, end])
  }
  scene.box('ivory', [0, -0.26, 0], [60, 0.52, 54])
  // Close the untended frontage gaps while keeping the lobby and core landings open.
  const clear = ceilingClearance[0]
  for (const sign of [-1, 1]) {
    for (const z of [-10, 10]) {
      scene.box('ivory', [sign * 30.2, clear / 2, z], [0.4, clear, 2])
    }
    scene.box('ivory', [sign * 24, clear / 2, -27.21], [12, clear, 0.42])
    scene.box('ivory', [sign * 21, clear / 2, 27.21], [18, clear, 0.42])
  }
  // Slender floor joints and a champagne border outline the walkable datum.
  for (let x = -28; x <= 28; x += 4) scene.box('paving', [x, 0.005, 0], [0.024, 0.002, 54])
  for (let z = -24; z <= 24; z += 4) scene.box('paving', [0, 0.006, z], [60, 0.002, 0.024])
  for (const side of [-1, 1]) {
    scene.box('champagne', [side * halfX, 0.007, 0], [0.055, 0.002, 2 * halfZ])
    scene.box('champagne', [0, 0.008, side * halfZ], [2 * halfX, 0.002, 0.055])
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

export function buildAtrium() {
  const scene = createBatches()
  addGround(scene)
  addArrival(scene)
  addFrontages(scene)
  building.levels.forEach((level, index) => {
    if (index > 0) addBalcony(scene, level, index)
  })
  addSkylight(scene)
  scene.finish()
  return { group: scene.group, dispose: scene.dispose }
}
