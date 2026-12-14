import { useFrame, useThree } from '@react-three/fiber'
import { useLayoutEffect, useRef } from 'react'
import { DirectionalLight, Group } from 'three'
import type { CharacterAsset } from './characterAsset'
import type { LocomotionState } from './characterAnimation'
import { characterLayer, characterPlacementName, type PlayerTransform } from './playerCamera'

const shadowInterval = 1 / 24

function refreshShadows(lights: readonly DirectionalLight[]) {
  for (const light of lights) light.shadow.needsUpdate = true
}

export function PlayerCharacter({ asset, spawn, locomotion }: {
  asset: CharacterAsset
  spawn: PlayerTransform
  locomotion: LocomotionState
}) {
  const get = useThree(state => state.get)
  const invalidate = useThree(state => state.invalidate)
  const shadowLights = useRef<DirectionalLight[]>([])
  const shadowElapsed = useRef(0)
  const skipDelta = useRef(true)

  useLayoutEffect(() => {
    const { scene } = get()
    const placement = new Group()
    placement.name = characterPlacementName
    placement.position.set(...spawn.position)
    placement.rotation.y = spawn.yaw
    placement.add(asset.model)
    // Attaching to the room includes the character in its close-up camera clearance.
    const room = scene.getObjectByName('NexTech') ?? scene
    const rig = scene.getObjectByName('NexTech lighting')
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
      placement.remove(asset.model)
      placement.removeFromParent()
      shadowLights.current = []
      refreshShadows(lights)
      invalidate()
    }
  }, [asset, get, invalidate, spawn])

  useLayoutEffect(() => {
    if (!asset.animation.active) skipDelta.current = true
    asset.animation.setState(locomotion)
    if (asset.animation.active) invalidate()
  }, [asset, invalidate, locomotion])

  useFrame((_, delta) => {
    const { animation } = asset
    if (!animation.active) return
    // A new canvas or a long frame gap can follow inspection, an idle view or
    // a hidden tab. Resume from the existing pose and playhead.
    const step = !skipDelta.current && delta <= 0.25 ? delta : 0
    skipDelta.current = false
    if (step > 0) {
      animation.update(step)
      shadowElapsed.current += step
      if (!animation.active || shadowElapsed.current >= shadowInterval) {
        refreshShadows(shadowLights.current)
        shadowElapsed.current %= shadowInterval
      }
    }
    if (animation.active) invalidate()
  })
  return null
}
