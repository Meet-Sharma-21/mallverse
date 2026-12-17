import {
  LinearFilter, PMREMGenerator, SRGBColorSpace, TextureLoader, WebGLCubeRenderTarget,
  type Scene, type Texture, type WebGLRenderer,
} from 'three'
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js'

// Direction of the photographed solar disc after the panorama's azimuth adjustment.
export const sunlightPosition: [number, number, number] = [-69.9, 111.3, 72.3]

export type ExteriorDaylightHandlers = {
  onSkyReady?: (texture: Texture) => void
  onEnvironmentReady?: (texture: Texture) => void
}

export function loadExteriorDaylight(
  scene: Scene,
  renderer: WebGLRenderer,
  invalidate: () => void,
  handlers?: ExteriorDaylightHandlers,
) {
  const manageScene = !handlers
  const background = scene.background
  const directory = import.meta.env.BASE_URL + 'textures/environment/'
  let retired = false
  let sky: WebGLCubeRenderTarget | undefined
  let reflections: WebGLCubeRenderTarget | undefined

  // The visible sky is independent of the buildings in the baked reflection panorama.
  // Cap both cube face sizes at 256. Only the reflection cube needs roughness mips.
  new TextureLoader().load(directory + 'kloofendal-sky-1k.jpg', source => {
    try {
      if (retired) return
      source.colorSpace = SRGBColorSpace
      source.minFilter = LinearFilter
      source.generateMipmaps = false
      sky = new WebGLCubeRenderTarget(256, { depthBuffer: false })
      sky.fromEquirectangularTexture(renderer, source)
      if (manageScene) scene.background = sky.texture
      else handlers.onSkyReady?.(sky.texture)
      invalidate()
    } finally {
      source.dispose()
    }
  })
  new HDRLoader().load(directory + 'kloofendal-daylight-1k.hdr', source => {
    try {
      if (retired) return
      const generator = new PMREMGenerator(renderer)
      try {
        reflections = generator.fromEquirectangular(source)
      } finally {
        generator.dispose()
      }
      if (manageScene) {
        scene.environment = reflections.texture
        scene.environmentIntensity = 0.95
      } else {
        handlers.onEnvironmentReady?.(reflections.texture)
      }
      invalidate()
    } finally {
      source.dispose()
    }
  })
  return () => {
    retired = true
    if (manageScene) {
      scene.background = background
      scene.environment = null
    }
    reflections?.dispose()
    sky?.dispose()
  }
}
