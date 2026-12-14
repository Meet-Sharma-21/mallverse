import { useFrame, useThree } from '@react-three/fiber'
import { useLayoutEffect, useRef } from 'react'
import { MathUtils, PerspectiveCamera, Spherical, Vector3, type Quaternion } from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { layout, viewpoints, type Viewpoint } from './layout'
import { fitProductCamera, type ProductCameraPose } from './productCamera'
import { cameraTravel, clearCameraPath, planCameraPath } from './cameraTravel'
import { createShowroomPlayerView } from './showroomPlayerCamera'
import { characterLayer, characterPlacementName, type createPlayerLook, type PlayerLook,
  type PlayerTransform, type ShowroomPerspective } from '../../player/playerCamera'
import { bindPlayerCameraInput } from '../../player/playerCameraInput'
import type { ProductDefinition } from '../../products/types'
import type { ProductSelection } from './productSelection'

export type ShowroomCameraMode = 'overview' | 'approaching' | 'close-up' | 'returning'
type Pose = ProductCameraPose & { rotation: Quaternion }
type Fit = NonNullable<ReturnType<typeof fitProductCamera>>
type OrbitSettings = Pick<OrbitControls, 'enabled' | 'enablePan' | 'rotateSpeed' |
  'minDistance' | 'maxDistance' | 'minPolarAngle' | 'maxPolarAngle' | 'minAzimuthAngle' | 'maxAzimuthAngle'>
export type ShowroomViewSnapshot = Readonly<{
  pose: Pose
  controls: OrbitSettings
  perspective: ShowroomPerspective
  player: PlayerTransform
  look: PlayerLook
  layers: number
  far: number
  zoom: number
}>

type Session = {
  camera: PerspectiveCamera
  controls: OrbitControls
  origin: ShowroomViewSnapshot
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

function saveView(camera: PerspectiveCamera, controls: OrbitControls, perspective: ShowroomPerspective,
  player: PlayerTransform, look: PlayerLook,
): ShowroomViewSnapshot {
  const { enabled, enablePan, rotateSpeed, minDistance, maxDistance, minPolarAngle, maxPolarAngle,
    minAzimuthAngle, maxAzimuthAngle } = controls
  return {
    pose: snapshot(camera, controls),
    perspective, player: { position: [...player.position], yaw: player.yaw }, look: { ...look }, layers: camera.layers.mask, far: camera.far, zoom: camera.zoom,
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

function restoreSession(active: Session) {
  active.releaseOrbit?.()
  active.releaseOrbit = undefined
  restoreCamera(active.camera, active.controls, active.origin)
}

function restoreCamera(camera: PerspectiveCamera, controls: OrbitControls, saved: ShowroomViewSnapshot) {
  Object.assign(controls, saved.controls)
  camera.layers.mask = saved.layers
  camera.far = saved.far
  camera.zoom = saved.zoom
  applyPose(camera, controls, saved.pose)
  if (controls.enabled) {
    controls.update()
    // OrbitControls re-derives the quaternion, so reapply the exact saved values.
    applyPose(camera, controls, saved.pose)
  }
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

export function ShowroomCamera({ view, revision, perspective, player, look, closeUp, collection, reducedMotion,
  restoredView, onMode, onArrival, onUnavailable }: {
  view: Viewpoint
  revision: number
  perspective: ShowroomPerspective
  player: PlayerTransform
  look: ReturnType<typeof createPlayerLook>
  closeUp: ProductSelection | null
  collection: readonly ProductDefinition[]
  reducedMotion: boolean
  restoredView: ShowroomViewSnapshot | null
  onMode: (mode: ShowroomCameraMode) => void
  onArrival: (selection: ProductSelection, origin: ShowroomViewSnapshot) => void
  onUnavailable: (message: string, retain?: ProductSelection) => void
}) {
  const get = useThree(state => state.get)
  const aspect = useThree(({ size }) => size.width / size.height)
  const controlsRef = useRef<OrbitControls | null>(null)
  const session = useRef<Session | null>(null)
  const fallback = useRef<{ origin: ShowroomViewSnapshot; selection: ProductSelection;
    collection: readonly ProductDefinition[] } | null>(null)
  const playerView = useRef<ReturnType<typeof createShowroomPlayerView> | null>(null)
  const lastOverview = useRef<{ view: Viewpoint; revision: number; pose: Pose } | null>(null)

  useLayoutEffect(() => {
    const { camera, gl, scene, invalidate } = get()
    if (!(camera instanceof PerspectiveCamera)) return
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
    controls.enabled = perspective === 'overview'
    if (perspective === 'first-person') camera.layers.disable(characterLayer)
    else camera.layers.enable(characterLayer)
    const requestFrame = () => invalidate()
    controls.addEventListener('change', requestFrame)
    const saved = restoredView?.perspective === perspective ? restoredView : undefined
    if (saved) {
      look.restore(saved.look)
      restoreCamera(camera, controls, saved)
    } else if (perspective === 'overview') {
      const previous = lastOverview.current
      camera.fov = 64
      camera.near = 0.08
      if (previous?.view === view && previous.revision === revision) applyPose(camera, controls, previous.pose)
      else {
        camera.updateProjectionMatrix()
        controls.update()
      }
    }
    if (perspective !== 'overview') {
      playerView.current = createShowroomPlayerView(camera, controls.target, scene, player, perspective, look, saved?.pose)
      if (!saved) playerView.current(0, true)
    }
    const canvas = gl.domElement
    const stage = canvas.closest<HTMLElement>('.zone-stage')
    const unbind = perspective === 'overview' ? undefined : bindPlayerCameraInput(canvas,
      () => !controls.enabled && !session.current && !fallback.current && stage?.dataset.selectionLocked !== 'true'
        ? perspective : null,
      (mode, x, y) => { look.rotate(mode, x, y); invalidate() },
      factor => { look.zoom(factor); invalidate() },
    )
    invalidate()
    return () => {
      const active = session.current
      if (perspective === 'overview') {
        const pose = active?.origin.pose ?? fallback.current?.origin.pose ?? snapshot(camera, controls)
        lastOverview.current = { view, revision, pose }
      }
      active?.releaseOrbit?.()
      session.current = null
      fallback.current = null
      playerView.current = null
      controlsRef.current = null
      unbind?.()
      controls.removeEventListener('change', requestFrame)
      controls.dispose()
    }
  }, [get, look, perspective, player, restoredView, view, revision])

  useLayoutEffect(() => {
    const { camera, scene, invalidate } = get()
    const controls = controlsRef.current
    if (!(camera instanceof PerspectiveCamera) || !controls) return
    const active = session.current
    const pending = fallback.current
    if (pending && (pending.collection !== collection || pending.selection !== closeUp)) {
      fallback.current = null
      if (!active) {
        restoreCamera(camera, controls, pending.origin)
        invalidate()
      }
    }
    if (active && active.collection !== collection) {
      restoreSession(active)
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
      const { fit, origin: { pose: overview } } = active
      let route = travelledPath(active, from).reverse()
      // A direct return is often shorter after orbiting. Keep the travelled path for detours.
      if (fit.travelClear(from, overview.position)) route = [from, overview.position]
      if (!clearCameraPath(route, fit.travelClear)) {
        restoreSession(active)
        session.current = null
        onUnavailable('The return route changed. Your previous view was restored.')
        onMode('overview')
        invalidate()
        return
      }
      begin(active, overview, route, 'returning')
      return
    }

    if (fallback.current?.selection === closeUp || (active?.selection === closeUp && active.aspect === aspect)) return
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
      }, perspective === 'first-person' ? architecture.getObjectByName(characterPlacementName) : undefined)
    const origin = active?.origin ?? saveView(camera, controls, perspective, player, look.read())
    if (!fit || !route) {
      if (display && architecture && products) {
        fallback.current = { origin, selection: closeUp, collection }
        controls.enabled = false
        onArrival(closeUp, origin)
      } else onUnavailable('This display is no longer available.')
      return
    }

    // Append a resize adjustment to the part of the original route already travelled.
    const prefix = active ? travelledPath(active, from).slice(0, -1) : []
    const travel = cameraTravel(route)
    const next: Session = {
      camera, controls, selection: closeUp, collection, fit, aspect,
      origin,
      entryPath: prefix.concat(travel.points),
      releaseOrbit: active?.releaseOrbit,
    }
    session.current = next
    const { pose } = fit
    const aiming = camera.clone()
    aiming.position.copy(pose.position)
    aiming.lookAt(pose.target)
    begin(next, { ...pose, rotation: aiming.quaternion }, travel.points, 'approaching', prefix.length)
  }, [aspect, closeUp, collection, get, look, onArrival, onMode, onUnavailable, perspective, player])

  useFrame(({ invalidate }, delta) => {
    if (fallback.current) return
    const active = session.current
    const flight = active?.flight
    if (!active || !flight) {
      if (!active && !closeUp && playerView.current?.(delta, reducedMotion)) invalidate()
      return
    }
    const { camera, controls } = active
    if (!advanceFlight(active, flight, reducedMotion)) {
      invalidate()
      return
    }
    active.flight = undefined
    if (flight.direction === 'returning') {
      restoreSession(active)
      session.current = null
      onMode('overview')
    } else {
      applyPose(camera, controls, flight.to)
      enableCloseOrbit(active)
      onMode('close-up')
      onArrival(active.selection, active.origin)
    }
  })
  return null
}
