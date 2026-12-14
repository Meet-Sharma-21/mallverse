import { MathUtils, Vector3 } from 'three'
import type { PlayerTransform } from './playerCamera'
import type { PlayerInputState } from './playerInput'
import type { createPlayerCollisionResolver } from './playerCollisionResolver'
import { cameraRelativeDirection, stepPlayerVelocity } from './playerMovement'

/** The showroom owns this transform across canvas lifetimes. A snapshot owns its own position array. */
export function createPlayerLocomotion(initial: PlayerTransform) {
  const position: [number, number, number] = [...initial.position]
  const transform = { position, yaw: initial.yaw }
  const velocity = new Vector3()
  const direction = new Vector3()
  const feet = new Vector3()
  const request = new Vector3()
  let speed = 0

  function stop() {
    velocity.setScalar(0)
    speed = 0
  }

  return {
    transform,
    get speed() { return speed },
    stop,
    restore(saved: PlayerTransform) {
      stop()
      const [x, y, z] = saved.position
      position[0] = x
      position[1] = y
      position[2] = z
      transform.yaw = saved.yaw
    },
    advance(input: PlayerInputState, cameraYaw: number, delta: number,
      collision: ReturnType<typeof createPlayerCollisionResolver>,
    ) {
      // Drop elapsed background time. Small steps also bound turning and acceleration on slow frames.
      const duration = Math.min(delta, 0.1)
      if (duration <= 0) return
      cameraRelativeDirection(input, cameraYaw, direction)
      const steps = Math.ceil(duration * 120)
      const dt = duration / steps
      let distance = 0
      for (let i = 0; i < steps; i++) {
        stepPlayerVelocity(velocity, direction, input.sprint, dt)
        if (velocity.lengthSq() === 0) break
        feet.fromArray(position)
        request.copy(velocity).multiplyScalar(dt)
        const result = collision.resolve(feet, request)
        if (result.overlap === 'unresolved') { stop(); return }
        position[0] += result.displacement.x
        position[2] += result.displacement.z
        const dx = result.displacement.x - result.recovery.x
        const dz = result.displacement.z - result.recovery.z
        const travelled = Math.hypot(dx, dz)
        const blocked = result.contacts.length > 0 && travelled < 1e-8
        if (!blocked) distance += travelled
        if (travelled > 1e-8) {
          const angle = Math.atan2(dx, dz) - transform.yaw
          transform.yaw += MathUtils.clamp(Math.atan2(Math.sin(angle), Math.cos(angle)), -9 * dt, 9 * dt)
        }
        if (result.limited || blocked) velocity.setScalar(0)
        for (const contact of result.contacts) {
          const inward = velocity.x * contact.normalX + velocity.z * contact.normalZ
          if (inward < 0) {
            velocity.x -= inward * contact.normalX
            velocity.z -= inward * contact.normalZ
          }
        }
        // A second, angled contact can invalidate the first tangent in a corner.
        if (result.contacts.length > 1 && result.contacts.some(contact =>
          velocity.x * contact.normalX + velocity.z * contact.normalZ < -1e-7)) velocity.setScalar(0)
      }
      speed = distance / duration
    },
  }
}

export type PlayerLocomotion = ReturnType<typeof createPlayerLocomotion>
