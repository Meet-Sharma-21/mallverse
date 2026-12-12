import {
  CubeTexture, DirectionalLight, Group, HemisphereLight, LinearFilter, PMREMGenerator, RectAreaLight, SRGBColorSpace, Vector3,
  type Scene, type WebGLRenderer,
} from 'three'
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js'
import { layout } from './layout'

// Shared lookup tables from Three.js. Each renderer releases its GPU copies on disposal.
RectAreaLightUniformsLib.init()

// A direction-dependent daylight value for the open storefront and its reflection capture.
function daylightBackground() {
  const size = 32
  const faces = Array.from({ length: 6 }, (_, face) => {
    const image = new ImageData(size, size)
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const u = 2 * (x + 0.5) / size - 1, v = 2 * (y + 0.5) / size - 1
        const elevation = (face === 2 ? 1 : face === 3 ? -1 : -v) / Math.hypot(u, v, 1)
        const fade = 1 - Math.exp(-3.4 * Math.abs(elevation))
        const index = (y * size + x) * 4
        image.data.set([
          198 - fade * (elevation > 0 ? 66 : 70),
          201 - fade * (elevation > 0 ? 48 : 69),
          202 - fade * (elevation > 0 ? 29 : 66), 255,
        ], index)
      }
    }
    return image
  })
  const sky = new CubeTexture(faces)
  sky.name = 'Storefront daylight'
  sky.colorSpace = SRGBColorSpace
  sky.minFilter = LinearFilter
  sky.generateMipmaps = false
  sky.needsUpdate = true
  return sky
}

export function lightShowroom(scene: Scene, renderer: WebGLRenderer) {
  const { width, depth, height } = layout
  const rig = new Group()
  rig.name = 'NexTech lighting'
  const bounce = new HemisphereLight('#edf3fa', '#c9bcae', 1.40)
  const daylight = new DirectionalLight('#f5f6f5', 0.72)
  daylight.position.set(1.0, height - 0.20, depth / 2 - 0.45)
  daylight.target.position.set(-0.5, 0, -2)
  daylight.castShadow = true
  daylight.shadow.mapSize.set(1024, 1024)
  Object.assign(daylight.shadow.camera, { left: -12, right: 12, top: 8, bottom: -8, near: 0.15, far: 32 })
  daylight.shadow.camera.updateProjectionMatrix()
  daylight.shadow.normalBias = 0.015
  daylight.shadow.autoUpdate = false
  daylight.shadow.needsUpdate = true
  rig.add(bounce, daylight, daylight.target)

  // The paired ceiling rows act as broad neutral sources across the counters and bays.
  for (const side of [-1, 1]) {
    const row = new RectAreaLight('#fff9f3', 5.8, 1.15, depth * 0.88)
    row.position.set(side * width * 0.33, height - 0.13, 0)
    row.up.set(0, 0, 1)
    row.lookAt(side * width * 0.37, 1.25, 0)
    rig.add(row)
  }
  const rear = new RectAreaLight('#ffebd4', 7.5, width * 0.55, 0.72)
  rear.position.set(-width * 0.12, height - 0.38, -depth * 0.34)
  rear.lookAt(-width * 0.12, 1.65, -depth / 2)
  rig.add(rear)
  const previousBackground = scene.background
  const sky = daylightBackground()
  scene.background = sky
  scene.add(rig)
  scene.updateMatrixWorld(true)

  // Capture only the lit room, before attaching the result to its materials.
  const previous = scene.environment
  scene.environment = null
  const generator = new PMREMGenerator(renderer)
  function releaseRig() {
    scene.environment = previous
    scene.background = previousBackground
    scene.remove(rig)
    sky.dispose()
    daylight.dispose()
  }
  try {
    const probe = generator.fromScene(scene, 0.045, 0.1, 48,
      { size: 128, position: new Vector3(0, 1.65, 0) })
    scene.environment = probe.texture
    return () => {
      releaseRig()
      probe.dispose()
    }
  } catch (error) {
    releaseRig()
    throw error
  } finally {
    generator.dispose()
  }
}
