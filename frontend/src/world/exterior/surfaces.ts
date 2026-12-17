import {
  BoxGeometry, BufferGeometry, Float32BufferAttribute, Group, InstancedMesh,
  Matrix4, Mesh, Quaternion, Vector3, type MeshStandardMaterial,
} from 'three'
import { createExteriorBoundaries, exteriorZoneName, type ExteriorSolid } from './exteriorBoundaries'

import { createExteriorMaterial, loadExteriorMaterials, textureProfile, type Finish } from './materials'
import { createPavingOcclusion } from './plazaOcclusion'
import { projectQuad, type SurfaceUV } from './surfaceUV'

export type Point = readonly [x: number, y: number, z: number]

/** Fixed architectural surfaces are batched by finish; repeated beams share one unit cube. */
export class ExteriorSurfaces {
  readonly zone = new Group()
  private boundaries: ReturnType<typeof createExteriorBoundaries>
  private faces = new Map<Finish, { positions: number[]; uv: number[] }>()
  private boxes = new Map<Finish, Matrix4[]>()
  private materials = new Map<Finish, MeshStandardMaterial>()
  private geometries = new Set<BufferGeometry>()
  private instances: InstancedMesh[] = []

  constructor(connectedPortal = false) {
    this.zone.name = exteriorZoneName
    this.boundaries = createExteriorBoundaries(connectedPortal)
  }

  quad(finish: Finish, a: Point, b: Point, c: Point, d: Point, solid?: ExteriorSolid, coordinates?: readonly SurfaceUV[]) {
    if (solid) this.boundaries.quad(solid, a, b, c, d)
    let data = this.faces.get(finish)
    if (!data) this.faces.set(finish, data = { positions: [], uv: [] })
    data.positions.push(...a, ...b, ...d, ...b, ...c, ...d)
    const profile = textureProfile(finish)
    if (profile) {
      const uv = coordinates ?? projectQuad(a, b, c, d)
      for (const index of [0, 1, 3, 1, 2, 3]) {
        const [u, v] = uv[index]
        data.uv.push(u / profile.repeat, v / profile.repeat)
      }
    }
  }

  private instance(finish: Finish, matrix: Matrix4) {
    let batch = this.boxes.get(finish)
    if (!batch) this.boxes.set(finish, batch = [])
    batch.push(matrix)
  }

  box(finish: Finish, centre: Point, size: Point, yaw = 0, solid?: ExteriorSolid) {
    const matrix = new Matrix4().makeRotationY(yaw).scale(new Vector3(...size)).setPosition(...centre)
    this.instance(finish, matrix)
    if (solid) this.boundaries.box(solid, matrix)
  }

  block(kind: ExteriorSolid, centre: Point, size: Point) {
    this.boundaries.box(kind, new Matrix4().makeScale(...size).setPosition(...centre))
  }

  beam(finish: Finish, a: Point, b: Point, width: number, depth = width, solid?: ExteriorSolid) {
    const start = new Vector3(...a)
    const axis = new Vector3(...b).sub(start)
    const length = axis.length()
    const rotation = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), axis.normalize())
    const matrix = new Matrix4().compose(start.addScaledVector(axis, length / 2), rotation,
      new Vector3(width, length, depth))
    this.instance(finish, matrix)
    if (solid) this.boundaries.box(solid, matrix, solid === 'support' ? Math.ceil(length / 0.6) : 1)
  }

  planterBounds(x: number, z: number, half: number, radius: number) {
    this.boundaries.planter(x, z, half, radius)
  }

  finish() {
    const cube = new BoxGeometry()
    cube.setAttribute('color', new Float32BufferAttribute(new Float32Array(cube.attributes.position.count * 3).fill(1), 3))
    this.geometries.add(cube)
    const material = (finish: Finish) => {
      let result = this.materials.get(finish)
      if (!result) {
        result = createExteriorMaterial(finish)
        this.materials.set(finish, result)
      }
      return result
    }
    for (const [finish, { positions, uv }] of this.faces) {
      const geometry = new BufferGeometry()
      geometry.setAttribute('position', new Float32BufferAttribute(positions, 3))
      geometry.computeVertexNormals()
      if (uv.length) geometry.setAttribute('uv', new Float32BufferAttribute(uv, 2))
      if (finish === 'limestone') {
        const colours = new Float32Array(positions.length)
        for (let i = 0; i < positions.length; i += 3) {
          const [x, y, z] = [positions[i], positions[i + 1], positions[i + 2]]
          const tone = 0.96 + 0.02 * Math.sin(x * 0.29 + z * 0.35) + 0.018 * Math.sin(y + z * 0.62)
          colours.fill(tone, i, i + 3)
        }
        geometry.setAttribute('color', new Float32BufferAttribute(colours, 3))
      }
      this.geometries.add(geometry)
      const mesh = new Mesh(geometry, material(finish))
      mesh.name = finish + ' surfaces'
      mesh.castShadow = mesh.receiveShadow = true
      this.zone.add(mesh)
    }
    for (const [finish, matrices] of this.boxes) {
      const mesh = new InstancedMesh(cube, material(finish), matrices.length)
      matrices.forEach((matrix, i) => mesh.setMatrixAt(i, matrix))
      mesh.name = finish + ' details'
      // Flush paving and inlays receive contact and sun shadows. Casting them
      // back onto the same plane introduces self-shadow patterns at grazing angles.
      mesh.castShadow = finish !== 'paving' && finish !== 'inlay'
      mesh.receiveShadow = true
      this.instances.push(mesh)
      this.zone.add(mesh)
    }
    const boundaries = this.boundaries.finish()
    const paving = this.materials.get('paving')
    if (paving) paving.aoMap = createPavingOcclusion(boundaries.player)
    this.zone.userData.exteriorBoundaries = boundaries
    this.boxes.clear()
    this.faces.clear()
    return boundaries
  }

  loadMaps(anisotropy: number, invalidate: () => void) {
    return loadExteriorMaterials(this.materials, anisotropy, invalidate)
  }

  dispose() {
    for (const instance of this.instances) instance.dispose()
    for (const geometry of this.geometries) geometry.dispose()
    this.materials.get('paving')?.aoMap?.dispose()
    for (const material of this.materials.values()) material.dispose()
  }
}
