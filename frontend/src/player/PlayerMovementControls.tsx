import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { createPlayerInput } from './playerInput'
import { bindPlayerTouchInput } from './playerTouchInput'
import { createPlayerCollisionResolver } from './playerCollisionResolver'
import type { PlayerLocomotion } from './playerLocomotion'
import type { createPlayerLook, ShowroomPerspective } from './playerCamera'
import type { PlayerCollisionBoundary } from './playerCollision'
import type { Scene } from 'three'

export function PlayerMovementControls({
  player,
  look,
  enabled,
  pending,
  perspective,
  touchControls,
  readBoundaries,
  boundaryVersion,
}: {
  player: PlayerLocomotion
  look: ReturnType<typeof createPlayerLook>
  enabled: boolean
  pending?: RefObject<unknown>
  readBoundaries: (scene: Scene) => readonly PlayerCollisionBoundary[] | undefined
  boundaryVersion?: () => unknown
  perspective: ShowroomPerspective
  touchControls: RefObject<HTMLDivElement | null>
}) {
  const get = useThree(state => state.get)
  const tick = useRef<((delta: number) => void) | null>(null)
  const touch = useRef<ReturnType<typeof bindPlayerTouchInput>>(undefined)
  const boundaryVersionRef = useRef(boundaryVersion)
  useEffect(() => {
    boundaryVersionRef.current = boundaryVersion
  }, [boundaryVersion])

  useLayoutEffect(() => {
    if (!enabled) return
    const { scene, invalidate } = get()
    const boundaries = readBoundaries(scene)
    if (!boundaries?.length) return
    const collision = createPlayerCollisionResolver(boundaries)
    let lastBoundaryVersion = boundaryVersionRef.current?.()
    const state = { right: 0, forward: 0, sprint: false }
    let wakeTime = performance.now()
    const wake = () => {
      if (!player.speed) wakeTime = performance.now()
      invalidate()
    }
    const touchInput = touchControls.current ? bindPlayerTouchInput(touchControls.current, wake) : undefined
    touch.current = touchInput
    const input = createPlayerInput(window, wake, () => {
      player.stop()
      touchInput?.clear()
    })
    input.setEnabled(true)
    tick.current = delta => {
      const nextVersion = boundaryVersionRef.current?.()
      if (nextVersion !== lastBoundaryVersion) {
        lastBoundaryVersion = nextVersion
        const updated = readBoundaries(scene)
        if (updated?.length) collision.setBoundaries(updated)
      }
      if (pending?.current) { input.clear(); return }
      input.read(state)
      touchInput?.merge(state)
      if (!state.forward && !state.right && !player.speed) return
      const elapsed = Math.min(delta, (performance.now() - wakeTime) / 1000)
      player.advance(state, look.read().yaw, elapsed, collision)
      if (player.speed || elapsed === 0) invalidate()
    }
    return () => {
      input.dispose()
      touchInput?.dispose()
      touch.current = undefined
      tick.current = null
    }
  }, [enabled, get, look, pending, player, touchControls, readBoundaries])
  useLayoutEffect(() => {
    if (touch.current?.clear()) player.stop()
  }, [perspective, player])
  useFrame((_, delta) => tick.current?.(delta), -3)
  return null
}
