import {
  DirectionalLight, Group, HemisphereLight, MathUtils, Mesh, Scene, Texture, WebGLRenderTarget,
  type Camera, type WebGLRenderer,
} from 'three'
import { buildAtrium } from '../world/atrium/architecture'
import { createAtriumEnvironment } from '../world/atrium/environment'
import { createAtriumSky } from '../world/atrium/lighting'
import { createAtriumSigns } from '../world/atrium/signage'
import { createPortalProbeBlend } from '../world/mall/portalLighting'

// Work starts during the plaza approach. Keep the CPU bake off the scroll
// thread and retire the worker as soon as its single buffer is transferred.
export function prepareAtrium(
  gl: WebGLRenderer, world: Scene, camera: Camera, invalidate: () => void,
  receive: (room: ArrivalAtrium) => void, fail: () => void,
) {
  const worker = new Worker(new URL('./arrivalLighting.worker.ts', import.meta.url), { type: 'module' })
  worker.onmessage = (event: MessageEvent<Uint8Array<ArrayBuffer>>) => {
    worker.terminate()
    try { receive(createArrivalAtrium(gl, world, camera, invalidate, event.data, fail)) }
    catch { fail() }
  }
  worker.onerror = () => {
    worker.terminate()
    fail()
  }
  return () => {
    worker.onmessage = worker.onerror = null
    worker.terminate()
  }
}

export type ArrivalAtrium = ReturnType<typeof createArrivalAtrium>

function createArrivalAtrium(
  gl: WebGLRenderer, world: Scene, camera: Camera, invalidate: () => void,
  lightingData: Uint8Array<ArrayBuffer>, fail: () => void,
) {
  // Isolate only the one-time environment capture. Both buildings are then
  // drawn together by the original landing camera with a shared depth buffer.
  const probeScene = new Scene()
  const sky = createAtriumSky()
  probeScene.background = sky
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
  const hemi = new HemisphereLight('#e9f1fa', '#a89b8a', 0.48)
  const env = createAtriumEnvironment(gl, probeScene, invalidate, { applyOnCapture: false })
  const anisotropy = Math.min(4, gl.capabilities.getMaxAnisotropy()) || 1
  let disposed = false
  let frame = 0
  let ready = false
  let settle: number | undefined
  const atrium = buildAtrium(anisotropy, undefined, {
    connectedPortal: true,
    lightingData,
    onResourcesReady: prepare,
    reflectionOptions: {
      motionBudget: { maxWidth: 448, maxHeight: 300, intervalMs: 40 },
      // Refresh once at full resolution after a pause, including when the
      // fountain is too far away to justify continuous water animation.
      onDeferredFrame(delay) {
        if (settle !== undefined) return
        settle = window.setTimeout(() => {
          settle = undefined
          if (!disposed) invalidate()
        }, Math.ceil(delay))
      },
    },
  })
  const signs = createAtriumSigns(anisotropy)
  if (signs) atrium.group.add(signs.mesh)
  const interior = new Group()
  interior.add(atrium.group, atrium.lantern)
  probeScene.add(sun, fill, hemi, interior)

  function prepare() {
    const textures = new Set<Texture>()
    interior.traverse(object => {
      if (!(object instanceof Mesh)) return
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        for (const value of Object.values(material)) {
          if (value instanceof Texture && !value.isRenderTargetTexture) textures.add(value)
        }
      }
    })
    const pending = textures.values()
    const upload = () => {
      try {
        const next = pending.next()
        if (next.done) {
          frame = requestAnimationFrame(capture)
          return
        }
        gl.initTexture(next.value)
        frame = requestAnimationFrame(upload)
      } catch { fail() }
    }
    frame = requestAnimationFrame(upload)
  }

  // Three compiles different programs for the linear probe and marble
  // reflection passes than for the tone-mapped screen. Select that variant
  // without drawing a frame or holding a target across an async boundary.
  function compileLinear(scene: Scene) {
    const previous = gl.getRenderTarget()
    const target = new WebGLRenderTarget(1, 1, { depthBuffer: false })
    try {
      gl.setRenderTarget(target)
      return gl.compileAsync(scene, camera)
    } finally {
      gl.setRenderTarget(previous)
      target.dispose()
    }
  }

  async function capture() {
    try {
      await compileLinear(probeScene)
      if (disposed) return
      await new Promise<void>(resolve => { frame = requestAnimationFrame(() => resolve()) })
      if (disposed) return
      env.capture()
      const probes = createPortalProbeBlend()
      probes.interior.value = env.getTexture()
      probes.prepare(interior)
      interior.visible = false
      sun.intensity = fill.intensity = 0
      world.add(interior)
      // Submit both variants with the final light count, keeping the
      // current plaza view unchanged while the driver links the programs.
      for (const compile of [compileLinear, (scene: Scene) => gl.compileAsync(scene, camera)]) {
        world.add(sun, fill)
        const compiled = compile(world)
        world.remove(sun, fill)
        await compiled
        if (disposed) return
      }
      world.add(sun, fill)
      ready = true
      invalidate()
    } catch {
      world.remove(interior, sun, fill)
      fail()
    }
  }

  let elapsed = 0.4
  let waterTail = 0
  let lastZ = Infinity

  return {
    get ready() { return ready },
    sky, hemi,
    update(z: number, blend: number, delta: number, paused: boolean) {
      interior.visible = ready && z < 72
      sun.intensity = 2.3 * blend
      fill.intensity = 0.14 * blend
      if (z > 47 || paused) waterTail = 0
      else if (z !== lastZ) waterTail = 2.5
      lastZ = z
      if (waterTail > 0) {
        elapsed += delta * MathUtils.smoothstep(waterTail, 0, 0.75)
        waterTail = Math.max(0, waterTail - delta)
        atrium.updateFountain(elapsed)
        invalidate()
      }
    },
    dispose() {
      disposed = true
      cancelAnimationFrame(frame)
      window.clearTimeout(settle)
      world.remove(interior, sun, fill)
      probeScene.clear()
      signs?.dispose()
      atrium.dispose()
      env.dispose()
      sky.dispose()
      sun.dispose()
      fill.dispose()
    },
  }
}
