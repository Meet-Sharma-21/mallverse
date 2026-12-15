import {
  BoxGeometry, BufferGeometry, DoubleSide, Float32BufferAttribute, Group, InstancedMesh,
  Matrix4, Mesh, MeshStandardMaterial, Quaternion, Texture, Vector3,
} from 'three'
import { createExteriorBoundaries, exteriorZoneName, type ExteriorSolid } from './exteriorBoundaries'

const finishes = {
  limestone: { color: '#dfd2bc', roughness: 0.73 },
  reveal: { color: '#46423e', roughness: 0.72 },
  bronze: { color: '#ba9468', metalness: 0.72, roughness: 0.34 },
  copper: { color: '#705442', metalness: 0.48, roughness: 0.46 },
  glazing: { color: '#68868b', metalness: 0.72, roughness: 0.16 },
  frame: { color: '#323f43', metalness: 0.45, roughness: 0.48 },
  roof: { color: '#a49e92', roughness: 0.8 },
  paving: { color: '#c4b9a7', roughness: 0.86 },
  inlay: { color: '#9b8e7b', roughness: 0.85, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 },
  planting: { color: '#647258', roughness: 1 },
  foliage: { color: '#83916b', roughness: 1 },
  light: { color: '#ffedce', emissive: '#ffdaa0', emissiveIntensity: 0.72 },
} as const

export type Finish = keyof typeof finishes
export type Point = readonly [x: number, y: number, z: number]

/** Fixed architectural surfaces are batched by finish; repeated beams share one unit cube. */
export class ExteriorSurfaces {
  readonly zone = new Group()
  private boundaries = createExteriorBoundaries()
  private faces = new Map<Finish, number[]>()
  private boxes = new Map<Finish, Matrix4[]>()
  private materials = new Map<Finish, MeshStandardMaterial>()
  private geometries = new Set<BufferGeometry>()
  private instances: InstancedMesh[] = []

  constructor() { this.zone.name = exteriorZoneName }

  quad(finish: Finish, a: Point, b: Point, c: Point, d: Point, solid?: ExteriorSolid) {
    if (solid) this.boundaries.quad(solid, a, b, c, d)
    let data = this.faces.get(finish)
    if (!data) this.faces.set(finish, data = [])
    data.push(...a, ...b, ...d, ...b, ...c, ...d)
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

  finish(environment: Texture) {
    const cube = new BoxGeometry()
    this.geometries.add(cube)
    const material = (finish: Finish) => {
      let result = this.materials.get(finish)
      if (!result) {
        result = new MeshStandardMaterial({ ...finishes[finish], side: DoubleSide, envMap: environment,
          envMapIntensity: finish === 'glazing' ? 1.1 : 0.45 })
        this.materials.set(finish, result)
      }
      return result
    }
    for (const [finish, vertices] of this.faces) {
      const geometry = new BufferGeometry()
      geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3))
      geometry.computeVertexNormals()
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
      mesh.castShadow = mesh.receiveShadow = true
      this.instances.push(mesh)
      this.zone.add(mesh)
    }
    this.zone.userData.exteriorBoundaries = this.boundaries.finish()
    this.boxes.clear()
    this.faces.clear()
  }

  dispose() {
    for (const instance of this.instances) instance.dispose()
    for (const geometry of this.geometries) geometry.dispose()
    for (const material of this.materials.values()) material.dispose()
  }
}
