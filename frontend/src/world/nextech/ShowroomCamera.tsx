import { useThree } from '@react-three/fiber'
import { useLayoutEffect, useRef } from 'react'
import { PerspectiveCamera, Spherical, Vector3 } from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { layout, viewpoints, type Viewpoint } from './layout'
import { fitProductCamera } from './productCamera'
import type { ProductSelection } from './productSelection'

export function ShowroomCamera({ view, revision, closeUp, onUnavailable }: {
  view: Viewpoint
  revision: number
  closeUp: ProductSelection | null
  onUnavailable: () => void
}) {
  const get = useThree(state => state.get)
  const aspect = useThree(({ size }) => size.width / size.height)
  const controlsRef = useRef<OrbitControls | null>(null)

  useLayoutEffect(() => {
    const { camera, gl, invalidate } = get()
    const pose = viewpoints[view]
    const radius = Math.min(layout.width, layout.depth) / 2 - 0.6
    const target = new Vector3(0, 1.45, 0)
    camera.position.setFromSphericalCoords(radius * pose.distance,
      Math.PI / 2 - pose.elevation, pose.azimuth).add(target)
    const controls = new OrbitControls(camera, gl.domElement)
    controlsRef.current = controls
    controls.target.copy(target)
    controls.enablePan = false
    controls.minDistance = radius * 0.55
    controls.maxDistance = radius
    controls.minPolarAngle = Math.acos((layout.height - 0.6 - target.y) / radius)
    controls.maxPolarAngle = Math.PI / 2 - 0.055
    controls.rotateSpeed = 0.5
    const requestFrame = () => invalidate()
    controls.addEventListener('change', requestFrame)
    controls.update()
    invalidate()
    return () => {
      controlsRef.current = null
      controls.removeEventListener('change', requestFrame)
      controls.dispose()
    }
  }, [get, view, revision])

  useLayoutEffect(() => {
    if (!closeUp) return
    const { camera, scene, invalidate } = get()
    const controls = controlsRef.current
    const architecture = scene.getObjectByName('NexTech')
    const products = scene.getObjectByName('NexTech products')
    const display = products?.children.find(object => object.userData.displayLocationId === closeUp.displayLocationId
      && object.userData.productId === closeUp.productId && object.userData.collection === closeUp.collection)
    if (!(camera instanceof PerspectiveCamera) || !controls || !architecture || !products || !display) {
      onUnavailable()
      return
    }
    const fit = fitProductCamera(display, architecture, products, aspect)
    if (!fit) {
      onUnavailable()
      return
    }
    const { pose, isSafe } = fit
    const previousPosition = camera.position.clone(), previousRotation = camera.quaternion.clone()
    const previousTarget = controls.target.clone()
    const previousFov = camera.fov, previousNear = camera.near
    const { minDistance, maxDistance, minPolarAngle, maxPolarAngle, minAzimuthAngle, maxAzimuthAngle } = controls
    const start = new Spherical().setFromVector3(pose.position.clone().sub(pose.target))
    const lastSafe = pose.position.clone()
    controls.target.copy(pose.target)
    controls.minDistance = start.radius * 0.82
    controls.maxDistance = start.radius * 1.65
    controls.minPolarAngle = Math.max(0.42, start.phi - 0.30)
    controls.maxPolarAngle = Math.min(Math.PI / 2 - 0.06, start.phi + 0.16)
    controls.minAzimuthAngle = start.theta - 0.44
    controls.maxAzimuthAngle = start.theta + 0.44
    camera.position.copy(pose.position)
    camera.fov = pose.fov
    camera.near = pose.near
    camera.updateProjectionMatrix()
    controls.update()

    function constrain() {
      if (isSafe(camera.position, lastSafe)) lastSafe.copy(camera.position)
      else {
        camera.position.copy(lastSafe)
        camera.lookAt(pose.target)
      }
    }
    controls.addEventListener('change', constrain)
    invalidate()
    return () => {
      controls.removeEventListener('change', constrain)
      Object.assign(controls, { minDistance, maxDistance, minPolarAngle, maxPolarAngle, minAzimuthAngle, maxAzimuthAngle })
      controls.target.copy(previousTarget)
      camera.position.copy(previousPosition)
      camera.fov = previousFov
      camera.near = previousNear
      camera.updateProjectionMatrix()
      controls.update()
      camera.position.copy(previousPosition)
      camera.quaternion.copy(previousRotation)
      camera.updateMatrixWorld(true)
      invalidate()
    }
  }, [aspect, closeUp, get, onUnavailable])
  return null
}
