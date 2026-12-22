import {
  LinearFilter, MeshPhysicalMaterial, PMREMGenerator, SRGBColorSpace, TextureLoader, WebGLCubeRenderTarget,
  type Scene, type Texture, type WebGLRenderer,
} from 'three'
import type { buildExterior } from './architecture'
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js'

// Direction of the photographed solar disc after the panorama's azimuth adjustment.
export const sunlightPosition: [number, number, number] = [-69.9, 111.3, 72.3]

export type ExteriorDaylightHandlers = {
  onError?: () => void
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
    } catch (error) {
      if (!handlers?.onError) throw error
      handlers.onError()
    } finally {
      source.dispose()
    }
  }, undefined, () => { if (!retired) handlers?.onError?.() })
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
    } catch (error) {
      if (!handlers?.onError) throw error
      handlers.onError()
    } finally {
      source.dispose()
    }
  }, undefined, () => { if (!retired) handlers?.onError?.() })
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

// Shade the curtain-wall joints
// and two recessed light strips behind each pane without building an interior.
export function lightGlass(glass: MeshPhysicalMaterial) {
  glass.envMapIntensity = 2.4
  glass.envMapRotation.y = 0.2
  glass.color.setHex(0x132126)
  glass.roughness = 0.05
  glass.clearcoatRoughness = 0.04
  glass.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
      vec3 ray = (vec4(-vViewPosition, 0.0) * viewMatrix).xyz;
      vec3 pane = cameraPosition + ray;
      vec2 slope = ray.xy / max(1.0, -ray.z);
      float level = mod(pane.y - 0.5, 6.0);
      float joint = abs(mod(level + 1.5, 3.0) - 1.5);
      float soffit = abs(level + slope.y * 2.0 - 5.42);
      float inner = abs(level + slope.y * 4.5 - 5.42);
      float baffle = abs(fract((pane.x + slope.x * 2.0) / 3.0) - 0.5);
      vec3 strips = vec3(1.0, 0.58, 0.24) * smoothstep(0.018, 0.055, baffle);
      strips *= 0.25 * exp(-soffit * 23.0) + 0.095 * exp(-inner * 12.0) + 0.045 * exp(-soffit * 2.0);
      outgoingLight = (outgoingLight + strips) * mix(0.48, 1.0, smoothstep(0.0, 0.09, joint));
      #include <opaque_fragment>
    `)
  }
}

export function lightDoors(exterior: ReturnType<typeof buildExterior>) {
  // Two fine frosted safety bands make the sliding glass legible at eye level.
  const pane = exterior.doors.glazing
  pane.envMapIntensity = 1.45
  pane.onBeforeCompile = shader => {
    shader.vertexShader = 'varying vec2 panelUv;\n' + shader.vertexShader.replace(
      '#include <uv_vertex>', '#include <uv_vertex>\n panelUv = uv;',
    )
    shader.fragmentShader = 'varying vec2 panelUv;\n' + shader.fragmentShader.replace(
      '#include <opaque_fragment>', `
        float line = abs(abs(panelUv.y - 0.34) - 0.009);
        float frost = 1.0 - smoothstep(0.001, 0.003 + fwidth(line), line);
        outgoingLight = mix(outgoingLight, vec3(0.86, 0.77, 0.61), frost * 0.82);
        diffuseColor.a = max(diffuseColor.a, 0.68 * frost);
        #include <opaque_fragment>
      `,
    )
  }
}
