import type { Vector3 } from 'three'
import type { PlayerInputState } from './playerInput'

export type PlayerMovementSettings = Readonly<{
  walkingSpeed: number
  runningSpeed: number
  acceleration: number
  deceleration: number
}>

/** Speeds in m/s, acceleration and deceleration in m/s². */
export const defaultPlayerMovement: PlayerMovementSettings = {
  walkingSpeed: 1.4,
  runningSpeed: 3.5,
  acceleration: 8,
  deceleration: 14,
}

/** Uses the player camera's yaw convention. Zero yaw faces +Z and screen right is -X. */
export function cameraRelativeDirection(input: Readonly<Pick<PlayerInputState, 'right' | 'forward'>>,
  cameraYaw: number, out: Vector3,
) {
  const { right, forward } = input
  const scale = 1 / Math.max(1, Math.hypot(right, forward))
  const sin = Math.sin(cameraYaw)
  const cos = Math.cos(cameraYaw)
  return out.set((forward * sin - right * cos) * scale, 0, (forward * cos + right * sin) * scale)
}

/** Advances X/Z velocity in place and leaves the vertical component to the caller. */
export function stepPlayerVelocity(velocity: Vector3, direction: Readonly<Pick<Vector3, 'x' | 'z'>>,
  sprint: boolean, deltaSeconds: number, settings: PlayerMovementSettings = defaultPlayerMovement,
) {
  const speed = sprint ? settings.runningSpeed : settings.walkingSpeed
  const targetX = direction.x * speed
  const targetZ = direction.z * speed
  const differenceX = targetX - velocity.x
  const differenceZ = targetZ - velocity.z
  const remaining = Math.hypot(differenceX, differenceZ)
  const slowing = targetX * targetX + targetZ * targetZ < velocity.x * velocity.x + velocity.z * velocity.z
  const rate = slowing ? settings.deceleration : settings.acceleration
  const step = Math.max(0, deltaSeconds) * rate
  if (remaining <= step) return velocity.set(targetX, velocity.y, targetZ)
  const fraction = step / remaining
  return velocity.set(velocity.x + differenceX * fraction, velocity.y, velocity.z + differenceZ * fraction)
}
