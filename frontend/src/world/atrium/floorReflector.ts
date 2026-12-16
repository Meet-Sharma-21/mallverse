import {
  Camera, HalfFloatType, LinearFilter, LinearMipmapLinearFilter, Matrix4,
  PerspectiveCamera, Plane, Vector2, Vector3, Vector4, WebGLRenderTarget,
  type Mesh, type Object3D, type Scene, type Texture, type WebGLRenderer,
} from 'three'

// Bounded, on-demand planar reflector for the Y = 0 signature marble floor group.
// Hides the entire floor group during the reflection render pass to prevent recursion,
// preserves vertical lens shift, and re-renders only when camera, viewport, or scene version changes.
export function createFloorReflection(triggerMesh: Mesh, hideGroup: Object3D, planeY = 0) {
  const normal = new Vector3(0, 1, 0)
  const planePoint = new Vector3(0, planeY, 0)
  const reflectorPlane = new Plane()
  const cameraWorldPosition = new Vector3()
  const rotationMatrix = new Matrix4()
  const lookAtPosition = new Vector3()
  const view = new Vector3()
  const target = new Vector3()
  const clipPlane = new Vector4()
  const q = new Vector4()
  const drawBufferSize = new Vector2()

  const textureMatrix = new Matrix4()
  const reflectionCamera = new PerspectiveCamera()
  const lastWorld = new Matrix4()
  const lastProjection = new Matrix4()

  let width = 512
  let height = 340
  let renderTarget = createTarget(width, height)
  let sceneVersion = 1
  let renderedVersion = -1
  let reflecting = false

  const textureUniform: { value: Texture } = { value: renderTarget.texture }
  const matrixUniform: { value: Matrix4 } = { value: textureMatrix }

  function createTarget(w: number, h: number) {
    const rt = new WebGLRenderTarget(w, h, {
      type: HalfFloatType,
      minFilter: LinearMipmapLinearFilter,
      magFilter: LinearFilter,
      generateMipmaps: true,
      depthBuffer: true,
    })
    rt.texture.name = 'Ground marble planar reflection'
    return rt
  }

  function resizeIfNeeded(renderer: WebGLRenderer) {
    renderer.getDrawingBufferSize(drawBufferSize)
    const targetW = Math.max(256, Math.min(768, Math.round(drawBufferSize.x * 0.45)))
    const targetH = Math.max(192, Math.min(512, Math.round(drawBufferSize.y * 0.45)))
    if (targetW !== width || targetH !== height) {
      width = targetW
      height = targetH
      renderTarget.texture.dispose()
      renderTarget.dispose()
      renderTarget = createTarget(width, height)
      textureUniform.value = renderTarget.texture
      renderedVersion = -1
      return true
    }
    return false
  }

  function matricesChanged(camera: Camera) {
    for (let i = 0; i < 16; i++) {
      if (Math.abs(lastWorld.elements[i] - camera.matrixWorld.elements[i]) > 1e-5) return true
      if (Math.abs(lastProjection.elements[i] - camera.projectionMatrix.elements[i]) > 1e-5) return true
    }
    return false
  }

  triggerMesh.onBeforeRender = (renderer: WebGLRenderer, scene: Scene, camera: Camera) => {
    if (reflecting || !(camera instanceof PerspectiveCamera)) return
    if (renderer.getRenderTarget() !== null) return

    const resized = resizeIfNeeded(renderer)
    if (!resized && renderedVersion === sceneVersion && !matricesChanged(camera)) {
      return
    }

    cameraWorldPosition.setFromMatrixPosition(camera.matrixWorld)
    if (cameraWorldPosition.y <= planeY + 0.02) return

    reflecting = true
    const prevVisible = hideGroup.visible
    hideGroup.visible = false

    const currentRenderTarget = renderer.getRenderTarget()
    const currentXrEnabled = renderer.xr.enabled
    const currentShadowAutoUpdate = renderer.shadowMap.autoUpdate

    try {
      view.subVectors(planePoint, cameraWorldPosition)
      view.reflect(normal).negate().add(planePoint)

      rotationMatrix.extractRotation(camera.matrixWorld)
      lookAtPosition.set(0, 0, -1).applyMatrix4(rotationMatrix).add(cameraWorldPosition)
      target.subVectors(planePoint, lookAtPosition).reflect(normal).negate().add(planePoint)

      reflectionCamera.position.copy(view)
      reflectionCamera.up.set(0, 1, 0).applyMatrix4(rotationMatrix).reflect(normal)
      reflectionCamera.lookAt(target)
      reflectionCamera.far = camera.far
      reflectionCamera.near = camera.near
      reflectionCamera.fov = camera.fov
      reflectionCamera.aspect = camera.aspect
      reflectionCamera.updateMatrixWorld()

      reflectionCamera.projectionMatrix.copy(camera.projectionMatrix)
      reflectionCamera.projectionMatrix.elements[9] *= -1
      reflectionCamera.projectionMatrix.elements[8] *= -1
      reflectionCamera.projectionMatrix.elements[12] *= -1

      textureMatrix.set(
        0.5, 0.0, 0.0, 0.5,
        0.0, 0.5, 0.0, 0.5,
        0.0, 0.0, 0.5, 0.5,
        0.0, 0.0, 0.0, 1.0,
      )
      textureMatrix.multiply(reflectionCamera.projectionMatrix)
      textureMatrix.multiply(reflectionCamera.matrixWorldInverse)

      reflectorPlane.setFromNormalAndCoplanarPoint(normal, planePoint)
      reflectorPlane.constant -= 0.015
      reflectorPlane.applyMatrix4(reflectionCamera.matrixWorldInverse)
      clipPlane.set(reflectorPlane.normal.x, reflectorPlane.normal.y, reflectorPlane.normal.z, reflectorPlane.constant)

      const proj = reflectionCamera.projectionMatrix
      q.x = (Math.sign(clipPlane.x) + proj.elements[8]) / proj.elements[0]
      q.y = (Math.sign(clipPlane.y) + proj.elements[9]) / proj.elements[5]
      q.z = -1.0
      q.w = (1.0 + proj.elements[10]) / proj.elements[14]
      clipPlane.multiplyScalar(2.0 / clipPlane.dot(q))
      proj.elements[2] = clipPlane.x
      proj.elements[6] = clipPlane.y
      proj.elements[10] = clipPlane.z + 1.0 - 0.002
      proj.elements[14] = clipPlane.w

      renderer.xr.enabled = false
      renderer.shadowMap.autoUpdate = false
      renderer.setRenderTarget(renderTarget)
      renderer.state.buffers.depth.setMask(true)
      renderer.clear()
      renderer.render(scene, reflectionCamera)

      lastWorld.copy(camera.matrixWorld)
      lastProjection.copy(camera.projectionMatrix)
      renderedVersion = sceneVersion
    } finally {
      renderer.xr.enabled = currentXrEnabled
      renderer.shadowMap.autoUpdate = currentShadowAutoUpdate
      renderer.setRenderTarget(currentRenderTarget)
      hideGroup.visible = prevVisible
      reflecting = false
    }
  }

  return {
    textureUniform,
    matrixUniform,
    markDirty() { sceneVersion++ },
    dispose() {
      triggerMesh.onBeforeRender = () => {}
      renderTarget.texture.dispose()
      renderTarget.dispose()
    },
  }
}
