import { PMREMGenerator, Vector3, type Scene, type WebGLRenderer, type WebGLRenderTarget } from 'three'

// Capture a static, scene-derived PMREM reflection probe from the actual lit Grand Atrium
// geometry and skylight sky dome so metals, glass, and balconies reflect real atrium architecture.
export function createAtriumEnvironment(
  renderer: WebGLRenderer,
  scene: Scene,
  invalidate: () => void,
) {
  const previousEnv = scene.environment
  const previousIntensity = scene.environmentIntensity
  const capturePosition = new Vector3(0, 7.5, 0)

  let target: WebGLRenderTarget | undefined

  function capture() {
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
      scene.environment = target.texture
      scene.environmentIntensity = 1.05
      invalidate()
    } finally {
      if (scene.environment === null) scene.environment = prev
      generator.dispose()
    }
  }

  return {
    capture,
    dispose() {
      scene.environment = previousEnv
      scene.environmentIntensity = previousIntensity
      target?.texture.dispose()
      target?.dispose()
    },
  }
}
