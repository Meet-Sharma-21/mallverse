import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { Box3, Group, MathUtils, Mesh, PerspectiveCamera, Spherical, Vector3 } from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import type { ProductCameraConfig } from './types'

export type InspectionMode = 'display' | 'entering' | 'inspection' | 'exiting'

type CameraProps = {
  mode: InspectionMode
  reset: number
  rotating: boolean
  reducedMotion: boolean
  onInteract: () => void
  onTransitionEnd: () => void
}

type Pose = { position: Vector3; target: Vector3 }
type Transition = {
  fromTarget: Vector3
  to: Pose
  from: Spherical
  toOffset: Spherical
  elapsed: number
  duration: number
}

function fitPose(model: Group, camera: PerspectiveCamera, target: Vector3, direction: Vector3, padding: number): Pose {
  const right = new Vector3().crossVectors(camera.up, direction).normalize()
  const up = new Vector3().crossVectors(direction, right)
  const margin = padding / Math.tan(camera.fov * Math.PI / 360)
  const point = new Vector3()
  let distance = 0

  // Fit the actual silhouette so empty bounding-box corners do not shrink the view.
  model.traverse(object => {
    if (!(object instanceof Mesh)) return
    const vertices = object.geometry.getAttribute('position')
    for (let index = 0; index < vertices.count; index++) {
      object.getVertexPosition(index, point).applyMatrix4(object.matrixWorld).sub(target)
      const extent = Math.max(Math.abs(point.dot(up)), Math.abs(point.dot(right)) / camera.aspect)
      distance = Math.max(distance, point.dot(direction) + extent * margin)
    }
  })

  return { position: target.clone().addScaledVector(direction, distance), target }
}

function viewDirection(x: number, y: number, azimuthDegrees?: number) {
  if (azimuthDegrees === undefined) return new Vector3(x, y, 1).normalize()
  const angle = MathUtils.degToRad(azimuthDegrees)
  const radius = Math.hypot(x, 1)
  return new Vector3(radius * Math.sin(angle), y, radius * Math.cos(angle)).normalize()
}

export default function InspectionCamera({
  model, inspectionModel, dimensions, config, mode, reset, rotating, reducedMotion, onInteract, onTransitionEnd,
}: CameraProps & { model: Group; inspectionModel?: Group; dimensions: Vector3; config?: ProductCameraConfig }) {
  const get = useThree(state => state.get)
  const aspect = useThree(state => state.size.width / state.size.height)
  const invalidate = useThree(state => state.invalidate)
  const controls = useRef<OrbitControls | null>(null)
  const poses = useRef<{ display: Pose; inspection: Pose } | null>(null)
  const target = useRef(new Vector3())
  const transition = useRef<Transition | null>(null)
  const { fieldOfViewDegrees = 35, displayAzimuthDegrees, inspectionAzimuthDegrees } = config ?? {}

  useLayoutEffect(() => {
    const { camera } = get()
    if (!(camera instanceof PerspectiveCamera)) return
    const center = new Vector3(0, dimensions.y / 2, 0)
    model.updateWorldMatrix(true, true)
    camera.aspect = aspect
    camera.fov = MathUtils.clamp(fieldOfViewDegrees, 20, 70)
    const inspectionCenter = inspectionModel
      ? new Box3().setFromObject(inspectionModel, true).getCenter(new Vector3())
      : center.clone().addScaledVector(camera.up, dimensions.y * 0.025)
    poses.current = {
      display: fitPose(model, camera, center, viewDirection(0.71, 0.21, displayAzimuthDegrees), 1.30),
      inspection: fitPose(inspectionModel ?? model, camera, inspectionCenter,
        viewDirection(0.43, 0.25, inspectionAzimuthDegrees), 1.14),
    }
    camera.near = dimensions.length() * 0.0125
    camera.far = poses.current.display.position.distanceTo(center) * 24
    camera.updateProjectionMatrix()
  }, [aspect, dimensions, displayAzimuthDegrees, fieldOfViewDegrees, get, inspectionAzimuthDegrees, inspectionModel, model])

  useLayoutEffect(() => {
    const { camera, gl } = get()
    if (!poses.current) return
    const { display, inspection } = poses.current
    const destination = mode === 'display' || mode === 'exiting' ? display : inspection
    transition.current = null

    if (mode === 'entering' || mode === 'exiting') {
      const fromTarget = target.current.clone()
      const from = new Spherical().setFromVector3(camera.position.clone().sub(fromTarget))
      const toOffset = new Spherical().setFromVector3(destination.position.clone().sub(destination.target))
      // Use the shorter arc so a return from the back of the product never crosses through it.
      toOffset.theta = from.theta + MathUtils.euclideanModulo(toOffset.theta - from.theta + Math.PI, 2 * Math.PI) - Math.PI
      transition.current = { fromTarget, to: destination, from, toOffset, elapsed: 0, duration: reducedMotion ? 0 : 0.75 }
      invalidate()
      return
    }

    target.current.copy(destination.target)
    camera.position.copy(destination.position)
    camera.lookAt(target.current)
    invalidate()
    if (mode === 'display') return

    const canvas = gl.domElement
    const orbit = new OrbitControls(camera, canvas)
    orbit.target.copy(target.current)
    orbit.minDistance = dimensions.length() * 0.59
    orbit.maxDistance = display.position.distanceTo(display.target) * 1.85
    orbit.minPolarAngle = Math.PI * 0.10
    orbit.maxPolarAngle = Math.PI * 0.495
    orbit.enablePan = false
    orbit.enableDamping = !reducedMotion
    orbit.dampingFactor = 0.095
    orbit.autoRotateSpeed = 0.85
    const requestFrame = () => invalidate()
    function inspectWithKeyboard(event: KeyboardEvent) {
      if (event.altKey || event.ctrlKey || event.metaKey) return
      const actions: Record<string, () => void> = {
        ArrowLeft: () => orbit.rotateLeft(0.12),
        ArrowRight: () => orbit.rotateLeft(-0.12),
        ArrowUp: () => orbit.rotateUp(0.12),
        ArrowDown: () => orbit.rotateUp(-0.12),
        '+': () => orbit.dollyIn(0.9),
        '=': () => orbit.dollyIn(0.9),
        '-': () => orbit.dollyOut(0.9),
      }
      if (!Object.hasOwn(actions, event.key)) return
      event.preventDefault()
      orbit.autoRotate = false
      onInteract()
      actions[event.key]()
    }
    orbit.addEventListener('change', requestFrame)
    orbit.addEventListener('start', onInteract)
    canvas.tabIndex = 0
    canvas.setAttribute('aria-label', '3D product view. Use arrow keys to orbit and plus or minus to zoom.')
    canvas.addEventListener('keydown', inspectWithKeyboard)
    controls.current = orbit
    orbit.update()
    return () => {
      canvas.removeEventListener('keydown', inspectWithKeyboard)
      canvas.removeAttribute('tabindex')
      canvas.removeAttribute('aria-label')
      orbit.removeEventListener('change', requestFrame)
      orbit.removeEventListener('start', onInteract)
      orbit.dispose()
      controls.current = null
    }
  }, [aspect, dimensions, displayAzimuthDegrees, fieldOfViewDegrees, get, inspectionAzimuthDegrees, invalidate, mode, model, inspectionModel, onInteract, reducedMotion, reset])

  useEffect(() => { invalidate() }, [rotating, invalidate])

  useFrame(({ camera }, delta) => {
    const active = transition.current
    if (active) {
      active.elapsed += Math.min(delta, 0.05)
      const progress = active.duration ? Math.min(active.elapsed / active.duration, 1) : 1
      const eased = progress * progress * (3 - 2 * progress)
      target.current.lerpVectors(active.fromTarget, active.to.target, eased)
      camera.position.setFromSphericalCoords(
        MathUtils.lerp(active.from.radius, active.toOffset.radius, eased),
        MathUtils.lerp(active.from.phi, active.toOffset.phi, eased),
        MathUtils.lerp(active.from.theta, active.toOffset.theta, eased),
      ).add(target.current)
      if (progress === 1) {
        camera.position.copy(active.to.position)
        transition.current = null
        onTransitionEnd()
      } else {
        invalidate()
      }
      camera.lookAt(target.current)
      return
    }

    const orbit = controls.current
    if (!orbit) return
    orbit.autoRotate = rotating
    orbit.update(Math.min(delta, 0.05))
    if (rotating) invalidate()
  })

  return null
}
