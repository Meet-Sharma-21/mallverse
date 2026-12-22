import { MathUtils, Vector3, type PerspectiveCamera } from 'three'

export type PlayerTransform = Readonly<{
  position: readonly [x: number, y: number, z: number]
  /** Radians from the asset's forward (+Z) direction. */
  yaw: number
}>

export const perspectives = ['third-person', 'first-person', 'overview'] as const
export type ShowroomPerspective = (typeof perspectives)[number]
export type PlayerPerspective = Exclude<ShowroomPerspective, 'overview'>

export const characterLayer = 1
export const characterPlacementName = 'Character spawn'
export const playerCameraNear = 0.035
export const thirdPersonFov = 62
export const eyeHeight = 1.66
export const firstPersonFov = 68
export const orbitHeight = 1.32
const defaultOrbitDistance = 3.3
const defaultPitch = -0.22
const pitchLimits = {
  'first-person': [-1.22, 1.22],
  'third-person': [-0.91, 0.31],
} as const

export type PlayerLook = Readonly<{ yaw: number; pitch: number; orbitDistance: number }>

export function createPlayerLook(initialYaw: number) {
  const initial = { yaw: initialYaw, pitch: defaultPitch, orbitDistance: defaultOrbitDistance }
  let look: PlayerLook = initial
  return {
    read: () => look,
    restore: (saved: PlayerLook) => { look = saved },
    reset: (yaw: number) => { look = { ...initial, yaw } },
    rotate(perspective: PlayerPerspective, x: number, y: number) {
      const [low, high] = pitchLimits[perspective]
      look = {
        ...look,
        yaw: MathUtils.euclideanModulo(look.yaw - x + Math.PI, 2 * Math.PI) - Math.PI,
        pitch: MathUtils.clamp(MathUtils.clamp(look.pitch, low, high) - y, low, high),
      }
    },
    zoom(factor: number) {
      look = { ...look, orbitDistance: MathUtils.clamp(look.orbitDistance * factor, 1.8, 5) }
    },
  }
}

export function createPlayerView() {
  const eye = new Vector3()
  const forward = new Vector3()
  const back = new Vector3()
  const prepared = { pivot: eye, back }

  return {
    prepare(transform: PlayerTransform, perspective: PlayerPerspective, look: PlayerLook) {
      const [low, high] = pitchLimits[perspective]
      const pitch = MathUtils.clamp(look.pitch, low, high)
      forward.set(Math.sin(look.yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(look.yaw) * Math.cos(pitch))
      eye.set(...transform.position)
      eye.y += perspective === 'first-person' ? eyeHeight : orbitHeight
      back.copy(forward).negate()
      return prepared
    },
    apply(camera: PerspectiveCamera, target: Vector3, perspective: PlayerPerspective, distance: number) {
      const firstPerson = perspective === 'first-person'
      const fov = firstPerson ? firstPersonFov : thirdPersonFov
      if (camera.fov !== fov || camera.near !== playerCameraNear) {
        camera.fov = fov
        camera.near = playerCameraNear
        camera.updateProjectionMatrix()
      }
      if (firstPerson) {
        camera.position.copy(eye)
        target.copy(eye).add(forward)
      } else {
        camera.position.copy(eye).addScaledVector(back, distance)
        target.copy(eye)
      }
      camera.lookAt(target)
      camera.updateMatrixWorld(true)
    },
  }
}
