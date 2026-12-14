import { BoxGeometry, BufferGeometry, ExtrudeGeometry, Group, InstancedMesh, Matrix4, Mesh, Object3D, PlaneGeometry, Shape, type Texture } from 'three'
import { applyFloorLighting, type Footprint } from './staticLighting'
import { createPalette } from './materials'
import type { PlayerSolidKind, PlayerSolidPart } from './playerBoundaries'
import type { SurfaceImages } from './surfaceMaps'

type Finish = keyof ReturnType<typeof createPalette>
type Surface = Finish | readonly [finish: Finish, playerSolid: PlayerSolidKind]

// A slab with rounded plan corners and a small bevel on its upper and lower edges.
function slabGeometry(w: number, h: number, d: number, r: number) {
  const x = w / 2, z = d / 2
  const s = new Shape()
  s.moveTo(-x + r, -z)
  s.lineTo(x - r, -z); s.quadraticCurveTo(x, -z, x, -z + r)
  s.lineTo(x, z - r); s.quadraticCurveTo(x, z, x - r, z)
  s.lineTo(-x + r, z); s.quadraticCurveTo(-x, z, -x, z - r)
  s.lineTo(-x, -z + r); s.quadraticCurveTo(-x, -z, -x + r, -z)
  const bevel = Math.min(0.014, h / 5)
  const geometry = new ExtrudeGeometry(s, { depth: h - 2 * bevel, bevelSize: bevel,
    bevelThickness: bevel, bevelSegments: 2, curveSegments: r < 0.05 ? 3 : 8 })
  geometry.translate(0, 0, bevel - h / 2)
  return geometry.rotateX(-Math.PI / 2)
}

export function showroomGeometry(images: SurfaceImages, anisotropy: number) {
  const zone = new Group()
  zone.name = 'NexTech'
  const palette = createPalette(images, anisotropy)
  const geometries = new Map<string, BufferGeometry>()
  const unit = new BoxGeometry()
  geometries.set('box', unit)
  const batches = new Map<string, { geometry: BufferGeometry; finish: Finish; matrices: Matrix4[] }>()
  const playerSolids: PlayerSolidPart[] = []
  const transform = new Object3D()
  function part(geometry: BufferGeometry, surface: Surface, x: number, y: number, z: number,
    w = 1, h = 1, d = 1, yaw = 0, pitch = 0) {
    const finish = typeof surface === 'string' ? surface : surface[0]
    const key = geometry.uuid + finish
    let batch = batches.get(key)
    if (!batch) {
      batch = { geometry, finish, matrices: [] }
      batches.set(key, batch)
    }
    transform.position.set(x, y, z)
    transform.scale.set(w, h, d)
    transform.rotation.set(pitch, yaw, 0, 'YXZ')
    transform.updateMatrix()
    const matrix = transform.matrix.clone()
    batch.matrices.push(matrix)
    if (typeof surface !== 'string') playerSolids.push({ kind: surface[1], geometry, matrix })
  }
  function box(f: Surface, x: number, y: number, z: number, w: number, h: number, d: number, yaw = 0, pitch = 0) {
    part(unit, f, x, y, z, w, h, d, yaw, pitch)
  }
  function slab(f: Surface, x: number, y: number, z: number, w: number, h: number, d: number, r: number, yaw = 0) {
    const key = [w, h, d, r].join(',')
    let geometry = geometries.get(key)
    if (!geometry) {
      geometry = slabGeometry(w, h, d, r)
      geometries.set(key, geometry)
    }
    part(geometry, f, x, y, z, 1, 1, 1, yaw)
  }

  const signPlane = new PlaneGeometry()
  geometries.set('sign', signPlane)
  function brand(x: number, y: number, z: number, w: number, h: number, yaw = 0) {
    part(signPlane, 'sign', x, y, z, w, h, 1, yaw)
  }

  function assemble(feet: Footprint[]) {
    applyFloorLighting(palette.stone, feet)
    for (const { geometry, finish, matrices } of batches.values()) {
      // Keep transparent panes individually sortable.
      if (finish === 'glass') {
        for (const matrix of matrices) {
          const mesh = new Mesh(geometry, palette.glass)
          matrix.decompose(mesh.position, mesh.quaternion, mesh.scale)
          zone.add(mesh)
        }
        continue
      }
      const mesh = new InstancedMesh(geometry, palette[finish], matrices.length)
      matrices.forEach((matrix, index) => mesh.setMatrixAt(index, matrix))
      mesh.receiveShadow = true
      mesh.castShadow = !['sign', 'warm', 'diffuser'].includes(finish)
      zone.add(mesh)
    }
  }
  function dispose() {
    for (const mesh of zone.children) if (mesh instanceof InstancedMesh) mesh.dispose()
    for (const geometry of geometries.values()) geometry.dispose()
    const textures = new Set<Texture>()
    for (const material of Object.values(palette)) {
      for (const map of [material.map, material.roughnessMap, material.normalMap, material.metalnessMap, material.lightMap, material.aoMap]) {
        if (map) textures.add(map)
      }
      material.dispose()
    }
    for (const texture of textures) texture.dispose()
  }
  return { zone, box, slab, brand, assemble, dispose, playerSolids }
}
