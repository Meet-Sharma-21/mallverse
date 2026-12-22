import { Mesh, Texture, type Camera, type Object3D, type Scene, type WebGLRenderer } from 'three'

// One lighting bake per visit. Keep the one MiB field off the scroll thread.
export function bakeLighting(receive: (data: Uint8Array<ArrayBuffer>) => void, fail: () => void) {
  const worker = new Worker(new URL('./arrivalLighting.worker.ts', import.meta.url), { type: 'module' })
  const stop = () => {
    worker.onmessage = worker.onerror = worker.onmessageerror = null
    worker.terminate()
  }
  worker.onmessage = (event: MessageEvent<Uint8Array<ArrayBuffer>>) => {
    stop()
    try { receive(event.data) } catch { fail() }
  }
  worker.onerror = worker.onmessageerror = () => {
    stop()
    fail()
  }
  return stop
}

// Stage real uploads, the reflection capture and shader linking separately.
// Never open a collision gate on a timer or a rejected compile.
export function prepareForView(
  gl: WebGLRenderer, scene: Scene, camera: Camera, root: Object3D,
  capture: () => void, ready: () => void, fail: () => void,
) {
  const textures = new Set<Texture>()
  root.traverse(object => {
    if (!(object instanceof Mesh)) return
    for (const material of [object.material].flat()) {
      for (const value of Object.values(material)) {
        if (value instanceof Texture && !value.isRenderTargetTexture) textures.add(value)
      }
    }
  })
  let retired = false
  const pending = textures.values()
  let captured = false
  function upload() {
    if (retired) return
    try {
      if (captured) {
        void gl.compileAsync(root, camera, scene).then(
          () => { if (!retired) ready() },
          () => { if (!retired) fail() },
        )
        return
      }
      for (let i = 0; i < 3; i++) {
        const next = pending.next()
        if (next.done) {
          capture()
          captured = true
          break
        }
        gl.initTexture(next.value)
      }
      frame = requestAnimationFrame(upload)
    } catch { fail() }
  }
  let frame = requestAnimationFrame(upload)
  return () => {
    retired = true
    cancelAnimationFrame(frame)
  }
}
