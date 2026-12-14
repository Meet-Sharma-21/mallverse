import { useFrame, useThree } from '@react-three/fiber'
import { useLayoutEffect, useRef, type RefObject } from 'react'
import { createPlayerInput } from '../../player/playerInput'
import { createPlayerCollisionResolver } from '../../player/playerCollisionResolver'
import type { PlayerLocomotion } from '../../player/playerLocomotion'
import type { createPlayerLook } from '../../player/playerCamera'
import type { NexTechPlayerBoundary } from './playerBoundaries'
import type { ProductSelection } from './productSelection'

export function ShowroomMovement({ player, look, enabled, pending }: {
  player: PlayerLocomotion
  look: ReturnType<typeof createPlayerLook>
  enabled: boolean
  pending: RefObject<ProductSelection | null>
}) {
  const get = useThree(state => state.get)
  const tick = useRef<((delta: number) => void) | null>(null)
  useLayoutEffect(() => {
    if (!enabled) return
    const { scene, invalidate } = get()
    const boundaries: readonly NexTechPlayerBoundary[] | undefined =
      scene.getObjectByName('NexTech')?.userData.playerCollisionBoundaries
    if (!boundaries?.length) return
    const collision = createPlayerCollisionResolver(boundaries)
    const state = { right: 0, forward: 0, sprint: false }
    let wakeTime = performance.now()
    const input = createPlayerInput(window, () => {
      if (!player.speed) wakeTime = performance.now()
      invalidate()
    }, player.stop)
    input.setEnabled(true)
    tick.current = delta => {
      if (pending.current) { input.clear(); return }
      input.read(state)
      if (!state.forward && !state.right && !player.speed) return
      const elapsed = Math.min(delta, (performance.now() - wakeTime) / 1000)
      player.advance(state, look.read().yaw, elapsed, collision)
      if (player.speed || elapsed === 0) invalidate()
    }
    return () => {
      input.dispose()
      tick.current = null
    }
  }, [enabled, get, look, pending, player])
  useFrame((_, delta) => tick.current?.(delta), -3)
  return null
}
