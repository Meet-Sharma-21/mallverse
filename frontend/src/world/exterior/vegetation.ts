import {
  Box3, Cache, Color, Group, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, Texture, Vector3,
  type BufferGeometry,
} from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'

export type PlantingBed = Readonly<{
  x: number
  z: number
  halfLength: number
  radius: number
  rimHeight: number
  crestHeight: number
}>

type Placement = Readonly<{ x: number; y: number; z: number; scale: number; yaw: number; tint: number }>

const files = {
  tree: 'wild-syringa.glb',
  fern: 'fern.glb',
  groundcover: 'flowering-groundcover.glb',
} as const

type Plant = keyof typeof files

function soilHeight(bed: PlantingBed, z: number) {
  // The island slopes from its stone rim to a raised ridge down the middle.
  return bed.crestHeight - (bed.crestHeight - bed.rimHeight) * Math.abs(z - bed.z) / (bed.radius * 0.73)
}

function plantBeds(beds: readonly PlantingBed[]) {
  const placements: Record<Plant, Placement[]> = { tree: [], fern: [], groundcover: [] }
  let seed = 9147
  const random = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 2 ** 32
  }
  for (const bed of beds) {
    const add = (plant: Plant, x: number, z: number, scale: number, yaw: number) => {
      placements[plant].push({ x, y: soilHeight(bed, z) - 0.025, z, scale, yaw, tint: 0.85 + random() * 0.15 })
    }
    for (const side of [-1, 1]) {
      const z = bed.z + 0.25 * side
      // Keep the asymmetric crown turned along the long axis of the bed.
      add('tree', bed.x + bed.halfLength * 0.52 * side, z, 0.83 + random() * 0.17,
        side * Math.PI / 2 + (random() - 0.5) * 0.52)
    }
    for (const side of [-1, 1]) {
      const start = -bed.halfLength + (side < 0 ? 1.0 : 1.85)
      for (let x = start; x <= bed.halfLength - 0.9; x += 2.05) {
        const z = bed.z + side * 0.36 + (random() - 0.5) * 0.21
        add('groundcover', bed.x + x + (random() - 0.5) * 0.40, z,
          0.67 + random() * 0.19, Math.PI * Math.round(random()) + (random() - 0.5) * 0.45)
      }
    }
    for (const side of [-1, 1]) {
      for (let x = -bed.halfLength + 0.65; x <= bed.halfLength - 0.65; x += 1.65 + random() * 0.43) {
        add('fern', bed.x + x, bed.z + side * (0.73 + random() * 0.13),
          0.95 + random() * 0.35, random() * Math.PI * 2)
      }
    }
  }
  return placements
}

function instancePlant(model: Group, plant: Plant, placements: readonly Placement[], group: Group,
  instances: InstancedMesh[], cameraBounds: Box3[],
) {
  const meshes: Mesh<BufferGeometry, MeshStandardMaterial>[] = []
  model.traverse(object => {
    if (object instanceof Mesh && object.material instanceof MeshStandardMaterial) meshes.push(object)
  })

  for (const [index, mesh] of meshes.entries()) {
    mesh.geometry.computeBoundingBox()
    const sourceBounds = mesh.geometry.boundingBox!
    const centre = sourceBounds.getCenter(new Vector3())
    // The tree meshes share a root origin. The two fern shapes and the
    // groundcover strip have independent origins in the downloaded scenes.
    const anchor = plant === 'tree' ? new Vector3() : new Vector3(centre.x, sourceBounds.min.y, centre.z)
    const copies = plant === 'fern' ? placements.filter((_, i) => i % meshes.length === index) : placements
    const batch = new InstancedMesh(mesh.geometry, mesh.material, copies.length)
    batch.name = `${plant} ${mesh.name}`
    // The trunks and crowns cast readable plaza shadows. The low underplanting
    // receives them, keeping the character's shadow refresh inexpensive.
    batch.castShadow = plant === 'tree'
    batch.receiveShadow = true
    const matrix = new Matrix4()
    const scale = new Vector3()
    const offset = new Vector3()
    const tint = new Color()
    copies.forEach(({ x, y, z, scale: size, yaw, tint: tone }, i) => {
      matrix.makeRotationY(yaw).scale(scale.setScalar(size))
      offset.copy(anchor).applyMatrix4(matrix)
      matrix.setPosition(x - offset.x, y - offset.y, z - offset.z)
      batch.setMatrixAt(i, matrix)
      batch.setColorAt(i, tint.setRGB(tone, tone, tone * 0.98))
      if (plant === 'tree' && mesh.name === 'trunk') {
        // The stone rim already contains the walking collider. The tighter,
        // measured lower-trunk proxy lets the camera orbit above the rim.
        cameraBounds.push(new Box3(new Vector3(-0.10, 0, -0.13), new Vector3(0.23, 1.26, 0.19)).applyMatrix4(matrix))
        cameraBounds.push(new Box3(new Vector3(-0.06, 1.26, -0.17), new Vector3(0.68, 2.40, 0.75)).applyMatrix4(matrix))
        // Approximate the dense crown core without treating every outer leaf as solid.
        cameraBounds.push(new Box3(new Vector3(-0.58, 2.65, -0.62), new Vector3(0.86, 4.10, 1.85)).applyMatrix4(matrix))
      }
    })
    batch.computeBoundingBox()
    batch.computeBoundingSphere()
    instances.push(batch)
    group.add(batch)
  }
}

export function mountExteriorVegetation(zone: Group, beds: readonly PlantingBed[], cameraBounds: Box3[],
  onReady: () => void,
) {
  const controller = new AbortController()
  const { signal } = controller
  const group = new Group()
  group.name = 'Exterior vegetation'
  zone.add(group)
  const placements = plantBeds(beds)
  const instances: InstancedMesh[] = []
  const cleanups: (() => void)[] = []
  const loader = new GLTFLoader()

  async function load(plant: Plant) {
    const response = await fetch(`${import.meta.env.BASE_URL}models/vegetation/${files[plant]}`, { signal })
    if (!response.ok) throw new Error(`Vegetation request returned ${response.status}`)
    const bytes = await response.arrayBuffer()
    signal.throwIfAborted()
    const { scene } = await loader.parseAsync(bytes, '')
    const geometries = new Set<BufferGeometry>()
    const materials = new Set<MeshStandardMaterial>()
    const textures = new Set<Texture>()
    const bitmaps = new Set<ImageBitmap>()
    scene.traverse(object => {
      if (!(object instanceof Mesh) || !(object.material instanceof MeshStandardMaterial)) return
      geometries.add(object.geometry)
      materials.add(object.material)
      for (const value of Object.values(object.material)) {
        if (!(value instanceof Texture)) continue
        textures.add(value)
        if (typeof ImageBitmap !== 'undefined' && value.image instanceof ImageBitmap) bitmaps.add(value.image)
      }
    })
    const dispose = () => {
      for (const geometry of geometries) geometry.dispose()
      for (const material of materials) material.dispose()
      for (const texture of textures) texture.dispose()
      if (!Cache.enabled) for (const bitmap of bitmaps) bitmap.close()
    }
    if (signal.aborted) { dispose(); return }
    cleanups.push(dispose)
    instancePlant(scene, plant, placements[plant], group, instances, cameraBounds)
    return scene
  }

  // The exterior stays usable while plants stream in. Refresh its static
  // shadow map once after the group has finished loading.
  const fern = load('fern').catch(() => undefined)
  void Promise.allSettled([load('tree'), fern, load('groundcover')]).then(() => {
    if (signal.aborted) return
    zone.userData.vegetationLoaded = true
    onReady()
  })

  return {
    group, fern,
    dispose() {
      controller.abort()
      group.removeFromParent()
      for (const instance of instances) instance.dispose()
      for (const cleanup of cleanups) cleanup()
    },
  }
}
