import { useFrame, useThree } from '@react-three/fiber'
import { useLayoutEffect, useRef } from 'react'
import { MathUtils, PerspectiveCamera, Quaternion, Vector3 } from 'three'
import { cameraTravel, planCameraPath } from '../nextech/cameraTravel'
import { fitProductCamera } from '../nextech/productCamera'
import type { ProductSelection } from '../nextech/productSelection'
import type { ConnectedShop } from './ConnectedNexTech'

type Pose = { position: Vector3; rotation: Quaternion; fov: number; near: number; layers: number }
export type MallInspectionPhase = 'walking' | 'approaching' | 'fading' | 'inspection' | 'leaving' | 'returning'

function snapshot(camera: PerspectiveCamera): Pose {
  return {
    position: camera.position.clone(), rotation: camera.quaternion.clone(),
    fov: camera.fov, near: camera.near, layers: camera.layers.mask,
  }
}

function restore(camera: PerspectiveCamera, pose: Pose) {
  camera.position.copy(pose.position)
  camera.quaternion.copy(pose.rotation)
  camera.fov = pose.fov
  camera.near = pose.near
  camera.layers.mask = pose.layers
  camera.updateProjectionMatrix()
  camera.updateMatrixWorld(true)
}

type Session = {
  saved: Pose
  destination: Pose
  path: Vector3[] | null
  elapsed: number
  travel: ReturnType<typeof cameraTravel> | null
  reverse: boolean
}

export function MallProductApproach({ phase, selection, shop, reducedMotion, onArrive, onRestore }: {
  phase: MallInspectionPhase
  selection: ProductSelection | null
  shop: ConnectedShop | null
  reducedMotion: boolean
  onArrive: (safePath: boolean) => void
  onRestore: () => void
}) {
  const get = useThree(state => state.get)
  const session = useRef<Session | null>(null)
  useLayoutEffect(() => {
    const { camera, invalidate } = get()
    if (!(camera instanceof PerspectiveCamera)) return
    if (phase === 'approaching') {
      const display = selection && shop?.displays.get(selection.displayLocationId)
      if (!shop || !display || display.selection !== selection) {
        onRestore()
        return
      }
      const saved = snapshot(camera)
      let path: Vector3[] | null = null
      const fit = fitProductCamera(display.object, shop.room, shop.products, camera.aspect, (pose, clear) => {
        path = planCameraPath(saved.position, pose.position, pose.target, clear)
        return !!path && path.every(point => point.x < -30.06)
      })
      const destination = snapshot(camera)
      if (fit) {
        destination.position.copy(fit.pose.position)
        camera.position.copy(fit.pose.position)
        camera.lookAt(fit.pose.target)
        destination.rotation.copy(camera.quaternion)
        destination.fov = fit.pose.fov
        destination.near = fit.pose.near
        restore(camera, saved)
      }
      session.current = {
        saved, destination, path: fit && path ? path : null, elapsed: 0,
        travel: fit && path ? cameraTravel(path) : null, reverse: false,
      }
      if (!fit || !path) onArrive(false)
      invalidate()
    } else if (phase === 'returning') {
      const active = session.current
      if (!active || !active.path || !active.travel || reducedMotion) {
        if (active) restore(camera, active.saved)
        session.current = null
        onRestore()
        invalidate()
        return
      }
      if (active.reverse) return
      // When Escape interrupts the approach, follow only the already traversed segment.
      const segment = active.travel.sample(new Vector3(), Math.min(1, active.elapsed / active.travel.duration))
      const visited = [...active.travel.points.slice(0, segment + 1), camera.position.clone()]
      active.destination = snapshot(camera)
      active.travel = cameraTravel(visited.reverse())
      active.reverse = true
      active.elapsed = 0
      invalidate()
    }
  }, [get, onArrive, onRestore, phase, reducedMotion, selection, shop])

  useFrame(({ camera, invalidate }, delta) => {
    const active = session.current
    if (!(camera instanceof PerspectiveCamera) || !active?.travel ||
      (phase !== 'approaching' && phase !== 'returning')) return
    active.elapsed += Math.min(0.05, delta)
    const progress = reducedMotion ? 1 : Math.min(1, active.elapsed / active.travel.duration)
    const eased = progress * progress * (3 - 2 * progress)
    const from = active.reverse ? active.destination : active.saved
    const to = active.reverse ? active.saved : active.destination
    active.travel.sample(camera.position, progress)
    camera.quaternion.slerpQuaternions(from.rotation, to.rotation, eased)
    camera.fov = MathUtils.lerp(from.fov, to.fov, eased)
    const nearLimit = 0.032 / Math.hypot(1, Math.tan(MathUtils.degToRad(camera.fov / 2)) * Math.hypot(1, camera.aspect))
    camera.near = Math.min(from.near, to.near, nearLimit)
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld(true)
    if (progress === 1) {
      restore(camera, to)
      if (active.reverse) {
        session.current = null
        onRestore()
      } else onArrive(true)
    }
    invalidate()
  }, -1)
  return null
}
