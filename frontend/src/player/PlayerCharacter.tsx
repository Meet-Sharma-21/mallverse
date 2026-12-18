import { useFrame, useThree } from '@react-three/fiber'
import { useLayoutEffect, useRef } from 'react'
import { DirectionalLight, Group, MathUtils } from 'three'
import type { CharacterAsset } from './characterAsset'
import type { LocomotionState } from './characterAnimation'
import type { PlayerLocomotion } from './playerLocomotion'
import { defaultPlayerMovement } from './playerMovement'
import { characterLayer, characterPlacementName } from './playerCamera'

const shadowInterval = 1 / 24

function refreshShadows(lights: readonly DirectionalLight[]) {
  for (const light of lights) light.shadow.needsUpdate = true
}

export function PlayerCharacter({ asset, player, preview, paused = false, roomName = 'NexTech', lightingName = 'NexTech lighting' }: {
  asset: CharacterAsset
  player: PlayerLocomotion
  preview?: LocomotionState
  paused?: boolean
  roomName?: string
  lightingName?: string
}) {
  const get = useThree(state => state.get)
  const invalidate = useThree(state => state.invalidate)
  const root = useRef<Group | null>(null)
  const shadowLights = useRef<DirectionalLight[]>([])
  const shadowElapsed = useRef(0)
  const skipDelta = useRef(true)

  useLayoutEffect(() => {
    const { scene } = get()
    const placement = new Group()
    placement.name = characterPlacementName
    root.current = placement
    placement.position.set(...player.transform.position)
    placement.rotation.y = player.transform.yaw
    placement.add(asset.model)
    // Attaching to the room includes the character in its close-up camera clearance.
    const room = scene.getObjectByName(roomName) ?? scene
    const rig = scene.getObjectByName(lightingName)
    const lights = (rig?.children ?? []).filter(
      (object): object is DirectionalLight => object instanceof DirectionalLight && object.castShadow,
    )
    // The existing shadow map still includes the character in first person.
    for (const light of lights) light.shadow.camera.layers.enable(characterLayer)
    shadowLights.current = lights
    room.add(placement)
    placement.updateWorldMatrix(true, false)
    asset.model.updateMatrixWorld(true)
    skipDelta.current = true
    shadowElapsed.current = 0
    refreshShadows(lights)
    invalidate()
    return () => {
      root.current = null
      placement.remove(asset.model)
      placement.removeFromParent()
      shadowLights.current = []
      refreshShadows(lights)
      invalidate()
    }
  }, [asset, get, invalidate, player, roomName, lightingName])

  useLayoutEffect(() => {
    invalidate()
  }, [invalidate, preview])

  useFrame((_, delta) => {
    if (paused) { skipDelta.current = true; return }
    const { animation } = asset
    const placement = root.current
    if (!placement) return
    const { position, yaw } = player.transform
    const moved = placement.position.x !== position[0] || placement.position.z !== position[2] ||
      placement.rotation.y !== yaw
    if (moved) {
      placement.position.fromArray(position)
      placement.rotation.y = yaw
      placement.updateWorldMatrix(true, false)
    }
    const speed = player.speed
    const state = preview ?? (speed < 0.02 ? 'stationary' :
      speed > defaultPlayerMovement.walkingSpeed * 1.35 ? 'running' : 'walking')
    if (!animation.active) skipDelta.current = true
    animation.setState(state)
    if (!animation.active) {
      if (moved) refreshShadows(shadowLights.current)
      return
    }
    const reference = state === 'running' ? defaultPlayerMovement.runningSpeed : defaultPlayerMovement.walkingSpeed
    const rate = preview || state === 'stationary' ? 1 : MathUtils.clamp(speed / reference, 0.35, 1.4)
    // A new canvas or a long frame gap can follow inspection, an idle view or
    // a hidden tab. Resume from the existing pose and playhead.
    const step = skipDelta.current ? 0 : Math.min(delta, 0.1)
    skipDelta.current = false
    if (step > 0) {
      animation.update(step, rate)
      shadowElapsed.current += step
      if (!animation.active || shadowElapsed.current >= shadowInterval) {
        refreshShadows(shadowLights.current)
        shadowElapsed.current %= shadowInterval
      }
    }
    if (animation.active) invalidate()
  }, -2)
  return null
}
