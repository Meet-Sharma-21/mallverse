import { useFrame, useThree } from '@react-three/fiber'
import { useLayoutEffect, useRef } from 'react'
import { MathUtils, PerspectiveCamera, Spherical, Vector3, type Quaternion } from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { layout, viewpoints, type Viewpoint } from './layout'
import { fitProductCamera, type ProductCameraPose } from './productCamera'
import { cameraTravel, clearCameraPath, planCameraPath } from './cameraTravel'
import type { ProductDefinition } from '../../products/types'
import type { ProductSelection } from './productSelection'

export type ShowroomCameraMode = 'overview' | 'approaching' | 'close-up' | 'returning'
type Pose = ProductCameraPose & { rotation: Quaternion }
type Fit = NonNullable<ReturnType<typeof fitProductCamera>>
type OrbitSettings = Pick<OrbitControls, 'enabled' | 'enablePan' | 'rotateSpeed' |
  'minDistance' | 'maxDistance' | 'minPolarAngle' | 'maxPolarAngle' | 'minAzimuthAngle' | 'maxAzimuthAngle'>
export type ShowroomOverview = Readonly<{ pose: Pose; controls: OrbitSettings }>

type Session = {
  camera: PerspectiveCamera
  controls: OrbitControls
  overview: ShowroomOverview
  selection: ProductSelection
  collection: readonly ProductDefinition[]
  fit: Fit
  aspect: number
  releaseOrbit?: () => void
  entryPath: Vector3[]
  flight?: {
    from: Pose
    to: Pose
    direction: 'approaching' | 'returning'
    travel: ReturnType<typeof cameraTravel>
    startedAt?: number
    segment: number
    entryOffset: number
  }
}

function snapshot(camera: PerspectiveCamera, controls: OrbitControls): Pose {
  return { position: camera.position.clone(), rotation: camera.quaternion.clone(),
    target: controls.target.clone(), fov: camera.fov, near: camera.near }
}

function saveOverview(camera: PerspectiveCamera, controls: OrbitControls): ShowroomOverview {
  const { enabled, enablePan, rotateSpeed, minDistance, maxDistance, minPolarAngle, maxPolarAngle,
    minAzimuthAngle, maxAzimuthAngle } = controls
  return {
    pose: snapshot(camera, controls),
    controls: { enabled, enablePan, rotateSpeed, minDistance, maxDistance, minPolarAngle, maxPolarAngle,
      minAzimuthAngle, maxAzimuthAngle },
  }
}

function applyPose(camera: PerspectiveCamera, controls: OrbitControls, pose: Pose) {
  controls.target.copy(pose.target)
  camera.position.copy(pose.position)
  camera.quaternion.copy(pose.rotation)
  camera.fov = pose.fov
  camera.near = pose.near
  camera.updateProjectionMatrix()
  camera.updateMatrixWorld(true)
}

function restoreOverview(active: Session) {
  const { camera, controls, overview } = active
  active.releaseOrbit?.()
  active.releaseOrbit = undefined
  restoreCamera(camera, controls, overview)
}

function restoreCamera(camera: PerspectiveCamera, controls: OrbitControls, overview: ShowroomOverview) {
  Object.assign(controls, overview.controls)
  applyPose(camera, controls, overview.pose)
  controls.update()
  // OrbitControls re-derives the quaternion, so reapply the exact saved values.
  applyPose(camera, controls, overview.pose)
}

function enableCloseOrbit(active: Session) {
  const { camera, controls, fit: { pose, isSafe } } = active
  const start = new Spherical().setFromVector3(pose.position.clone().sub(pose.target))
  const lastSafe = pose.position.clone()
  controls.minDistance = start.radius * 0.82
  controls.maxDistance = start.radius * 1.65
  controls.minPolarAngle = Math.max(0.42, start.phi - 0.30)
  controls.maxPolarAngle = Math.min(Math.PI / 2 - 0.06, start.phi + 0.16)
  controls.minAzimuthAngle = start.theta - 0.44
  controls.maxAzimuthAngle = start.theta + 0.44
  controls.enabled = true
  controls.update()
  function constrain() {
    // Keep the fitted pose reachable so a close-up orbit always has a route back.
    if (isSafe(camera.position, lastSafe) && active.fit.travelClear(camera.position, pose.position)) {
      lastSafe.copy(camera.position)
    } else {
      camera.position.copy(lastSafe)
      camera.lookAt(pose.target)
    }
  }
  controls.addEventListener('change', constrain)
  active.releaseOrbit = () => controls.removeEventListener('change', constrain)
}

function travelledPath(active: Session, position: Vector3) {
  const flight = active.flight
  const visited = flight?.direction === 'approaching'
    ? active.entryPath.slice(0, flight.entryOffset + flight.segment + 1) : active.entryPath
  return [...visited, position.clone()]
}

function advanceFlight(active: Session, flight: NonNullable<Session['flight']>, reducedMotion: boolean) {
  const now = performance.now()
  flight.startedAt ??= now
  const progress = reducedMotion ? 1 : Math.min(1, (now - flight.startedAt) / (flight.travel.duration * 1000))
  const eased = progress * progress * (3 - 2 * progress)
  const { camera, controls } = active
  flight.segment = flight.travel.sample(camera.position, progress)
  controls.target.lerpVectors(flight.from.target, flight.to.target, eased)
  camera.quaternion.slerpQuaternions(flight.from.rotation, flight.to.rotation, eased)
  camera.fov = MathUtils.lerp(flight.from.fov, flight.to.fov, eased)
  // Keep the near plane within the padded travel corridor even on very wide viewports.
  const tanVertical = Math.tan(camera.fov * Math.PI / 360)
  const nearLimit = 0.032 / Math.hypot(1, tanVertical, tanVertical * camera.aspect)
  camera.near = Math.min(flight.from.near, flight.to.near, nearLimit)
  camera.updateProjectionMatrix()
  camera.updateMatrixWorld(true)
  return progress === 1
}

export function ShowroomCamera({ view, revision, closeUp, collection, reducedMotion, restoredOverview, onMode, onArrival, onUnavailable }: {
  view: Viewpoint
  revision: number
  closeUp: ProductSelection | null
  collection: readonly ProductDefinition[]
  reducedMotion: boolean
  restoredOverview: ShowroomOverview | null
  onMode: (mode: ShowroomCameraMode) => void
  onArrival: (selection: ProductSelection, overview: ShowroomOverview) => void
  onUnavailable: (message: string, retain?: ProductSelection) => void
}) {
  const get = useThree(state => state.get)
  const aspect = useThree(({ size }) => size.width / size.height)
  const controlsRef = useRef<OrbitControls | null>(null)
  const session = useRef<Session | null>(null)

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
    if (restoredOverview && camera instanceof PerspectiveCamera) restoreCamera(camera, controls, restoredOverview)
    else controls.update()
    invalidate()
    return () => {
      const active = session.current
      if (active) restoreOverview(active)
      session.current = null
      controlsRef.current = null
      controls.removeEventListener('change', requestFrame)
      controls.dispose()
    }
  }, [get, restoredOverview, view, revision])

  useLayoutEffect(() => {
    const { camera, scene, invalidate } = get()
    const controls = controlsRef.current
    if (!(camera instanceof PerspectiveCamera) || !controls) return
    const active = session.current
    if (active && active.collection !== collection) {
      restoreOverview(active)
      session.current = null
      onMode('overview')
      invalidate()
      return
    }

    function begin(active: Session, to: Pose, points: Vector3[], direction: 'approaching' | 'returning',
      entryOffset = 0,
    ) {
      active.releaseOrbit?.()
      active.releaseOrbit = undefined
      active.controls.enabled = false
      active.flight = { from: snapshot(active.camera, active.controls), to, direction,
        travel: cameraTravel(points), segment: 0, entryOffset }
      onMode(direction)
      invalidate()
    }

    if (!closeUp) {
      if (!active || active.flight?.direction === 'returning') return
      const from = camera.position.clone()
      const { fit, overview: { pose: overview } } = active
      let route = travelledPath(active, from).reverse()
      // A direct return is often shorter after orbiting. Keep the travelled path for detours.
      if (fit.travelClear(from, overview.position)) route = [from, overview.position]
      if (!clearCameraPath(route, fit.travelClear)) {
        // The collection is static during a flight, so this only applies if its geometry changed.
        onUnavailable('The return route is blocked.', active.selection)
        return
      }
      begin(active, overview, route, 'returning')
      return
    }

    if (active && active.selection === closeUp && active.aspect === aspect) return
    if (!(aspect > 0) || !Number.isFinite(aspect)) return
    const architecture = scene.getObjectByName('NexTech')
    const products = scene.getObjectByName('NexTech products')
    const display = products?.children.find(object => object.userData.displayLocationId === closeUp.displayLocationId
      && object.userData.productId === closeUp.productId && object.userData.collection === closeUp.collection)
    let route: Vector3[] | null = null
    const from = camera.position.clone()
    const fit = display && architecture && products && fitProductCamera(display, architecture, products, aspect,
      (pose, clear) => {
        route = planCameraPath(from, pose.position, pose.target, clear)
        return route !== null
      })
    if (!fit || !route) {
      if (display && architecture && products) onArrival(closeUp, active?.overview ?? saveOverview(camera, controls))
      else onUnavailable('This display is no longer available.')
      return
    }

    // Append a resize adjustment to the part of the original route already travelled.
    const prefix = active ? travelledPath(active, from).slice(0, -1) : []
    const travel = cameraTravel(route)
    const next: Session = {
      camera, controls, selection: closeUp, collection, fit, aspect,
      overview: active?.overview ?? saveOverview(camera, controls),
      entryPath: prefix.concat(travel.points),
      releaseOrbit: active?.releaseOrbit,
    }
    session.current = next
    const { pose } = fit
    const aiming = camera.clone()
    aiming.position.copy(pose.position)
    aiming.lookAt(pose.target)
    begin(next, { ...pose, rotation: aiming.quaternion }, travel.points, 'approaching', prefix.length)
  }, [aspect, closeUp, collection, get, onArrival, onMode, onUnavailable])

  useFrame(({ invalidate }) => {
    const active = session.current
    const flight = active?.flight
    if (!active || !flight) return
    const { camera, controls } = active
    if (!advanceFlight(active, flight, reducedMotion)) {
      invalidate()
      return
    }
    active.flight = undefined
    if (flight.direction === 'returning') {
      restoreOverview(active)
      session.current = null
      onMode('overview')
    } else {
      applyPose(camera, controls, flight.to)
      enableCloseOrbit(active)
      onMode('close-up')
      onArrival(active.selection, active.overview)
    }
  })
  return null
}
