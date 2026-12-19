import {
  DirectionalLight, FramebufferTexture, HemisphereLight, MathUtils, PerspectiveCamera,
  Scene, ShaderMaterial, type WebGLRenderer,
} from 'three'
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js'
import { buildAtrium } from '../world/atrium/architecture'
import { createAtriumEnvironment } from '../world/atrium/environment'
import { createAtriumSky } from '../world/atrium/lighting'
import { createAtriumSigns } from '../world/atrium/signage'

// Keep the chandelier and fountain on the same axis as the entrance wordmark.
// Descend in a shallow arc to bring the water and marble into the foreground.
function compose(camera: PerspectiveCamera, aspect: number, progress: number) {
  const wide = aspect > 1
  const t = MathUtils.smoothstep(progress, 1.15, 2)
  camera.position.set(15 - 7.3 * t, 5.4 - 3 * t, 15 + 0.8 * Math.sin(Math.PI * t))
  camera.lookAt(0, 9, 0)
  camera.fov = wide ? 76 + 2 * t : 103
  const anchor = wide ? 0.69 : 0.5
  camera.setViewOffset(aspect, 1, (0.5 - anchor) * aspect, wide ? -0.032 : 0.141, aspect, 1)
}

// Both frames are already tone-mapped. Blend their display colours directly,
// keeping just one temporary copy of the entrance during the dissolve.
function entranceFrame(gl: WebGLRenderer) {
  const { width, height } = gl.domElement
  const frame = new FramebufferTexture(width, height)
  gl.copyFramebufferToTexture(frame)
  const opacity = { value: 1 }
  const material = new ShaderMaterial({
    uniforms: { frame: { value: frame }, opacity },
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 0., 1.); }',
    fragmentShader: `
      uniform sampler2D frame;
      uniform float opacity;
      void main() {
        gl_FragColor = vec4(texelFetch(frame, ivec2(gl_FragCoord.xy), 0).rgb, opacity);
      }
    `,
    transparent: true, depthTest: false, depthWrite: false,
  })
  const overlay = new FullScreenQuad(material)
  return {
    width, height,
    draw(mix: number) {
      opacity.value = 1 - MathUtils.smoothstep(mix, 0, 1)
      const clear = gl.autoClear
      gl.autoClear = false
      try { overlay.render(gl) } finally { gl.autoClear = clear }
    },
    dispose() {
      overlay.dispose()
      material.dispose()
      frame.dispose()
    },
  }
}

export function createArrivalAtrium(gl: WebGLRenderer, invalidate: () => void) {
  const scene = new Scene()
  const camera = new PerspectiveCamera(76, 1, 0.12, 220)
  const sky = createAtriumSky()
  scene.background = sky
  const sun = new DirectionalLight('#fff3e0', 2.3)
  sun.position.set(-11, 23, 9)
  sun.castShadow = true
  sun.shadow.mapSize.set(2048, 2048)
  Object.assign(sun.shadow, {
    intensity: 0.6, normalBias: 0.025, bias: -0.0002, radius: 2.2,
    autoUpdate: false, needsUpdate: true,
  })
  Object.assign(sun.shadow.camera, { left: -32, right: 32, top: 28, bottom: -28, near: 2, far: 64 })
  sun.shadow.camera.updateProjectionMatrix()
  const fill = new DirectionalLight('#fff3e1', 0.14)
  fill.position.set(0, -3, 23)
  scene.add(sun, fill, new HemisphereLight('#e9f1fa', '#a89b8a', 0.48))

  const env = createAtriumEnvironment(gl, scene, invalidate)
  const anisotropy = Math.min(4, gl.capabilities.getMaxAnisotropy()) || 1
  let ready = false
  const atrium = buildAtrium(anisotropy, undefined, {
    onResourcesReady() {
      ready = true
      invalidate()
    },
  })
  const signs = createAtriumSigns(anisotropy)
  if (signs) atrium.group.add(signs.mesh)
  scene.add(atrium.group)
  let entrance: ReturnType<typeof entranceFrame> | undefined
  let elapsed = 0.4
  let waterTail = 0
  let lastProgress = 0
  let mix = 0

  return {
    get ready() { return ready },
    get mix() { return mix },
    render(inside: boolean, progress: number, aspect: number, delta: number, exterior: () => void, paused = false) {
      // Finish the dissolve even if scrolling stops, and reverse it in place.
      mix = MathUtils.clamp(mix + (inside ? delta : -delta) / 0.86, 0, 1)
      const blending = mix > 0 && mix < 1
      if (entrance && (!blending || entrance.width !== gl.domElement.width || entrance.height !== gl.domElement.height)) {
        entrance.dispose()
        entrance = undefined
      }
      if (mix === 0) {
        exterior()
        invalidate()
        return
      }
      if (blending && !entrance) {
        exterior()
        entrance = entranceFrame(gl)
      }
      if (!env.getTexture()) {
        env.capture()
        // Retain the skylight's illumination while silhouetting the fine gold rings.
        scene.backgroundIntensity = 0.74
      }
      compose(camera, aspect, progress)
      // Let the fountain settle gently after the shot stops moving.
      if (paused && mix === 1) waterTail = 0
      else if (blending || progress !== lastProgress) waterTail = 2.5
      lastProgress = progress
      elapsed += delta * MathUtils.smoothstep(waterTail, 0, 0.75)
      waterTail = Math.max(0, waterTail - delta)
      atrium.updateFountain(elapsed)
      gl.render(scene, camera)
      entrance?.draw(mix)
      if (blending || waterTail > 0) invalidate()
    },
    dispose() {
      entrance?.dispose()
      signs?.dispose()
      atrium.dispose()
      env.dispose()
      sky.dispose()
      sun.dispose()
      fill.dispose()
      scene.clear()
    },
  }
}
