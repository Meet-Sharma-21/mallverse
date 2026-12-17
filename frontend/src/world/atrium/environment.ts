import { PMREMGenerator, Vector3, type Scene, type WebGLRenderer, type WebGLRenderTarget } from 'three'

export type AtriumEnvironmentOptions = {
  applyOnCapture?: boolean
}

// Capture a static, scene-derived PMREM reflection probe from the actual lit Grand Atrium
// geometry and skylight sky dome so metals, glass, and balconies reflect real atrium architecture.
export function createAtriumEnvironment(
  renderer: WebGLRenderer,
  scene: Scene,
  invalidate: () => void,
  options: AtriumEnvironmentOptions = {},
) {
  const applyOnCapture = options.applyOnCapture ?? true
  const previousEnv = scene.environment
  const previousIntensity = scene.environmentIntensity
  const capturePosition = new Vector3(0, 7.5, 0)

  let target: WebGLRenderTarget | undefined

  function capture(isolate?: () => () => void) {
    const restore = isolate?.()
    const generator = new PMREMGenerator(renderer)
    const prev = scene.environment
    scene.environment = null
    scene.updateMatrixWorld(true)
    try {
      const nextTarget = generator.fromScene(scene, 0.032, 0.1, 140, {
        size: 256,
        position: capturePosition,
      })
      target?.texture.dispose()
      target?.dispose()
      target = nextTarget
      if (applyOnCapture) {
        scene.environment = target.texture
        scene.environmentIntensity = 1.05
        invalidate()
      } else {
        scene.environment = prev
      }
    } finally {
      if (scene.environment === null) scene.environment = prev
      generator.dispose()
      restore?.()
    }
  }

  return {
    capture,
    getTexture: () => target?.texture ?? null,
    dispose() {
      if (applyOnCapture) {
        scene.environment = previousEnv
        scene.environmentIntensity = previousIntensity
      }
      target?.texture.dispose()
      target?.dispose()
    },
  }
}
