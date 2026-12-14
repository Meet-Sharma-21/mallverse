import { useThree } from '@react-three/fiber'
import { useLayoutEffect } from 'react'
import { DirectionalLight, Group } from 'three'
import type { CharacterAsset } from './characterAsset'

export type CharacterSpawn = Readonly<{
  position: readonly [x: number, y: number, z: number]
  /** Radians from the asset's forward (+Z) direction. */
  yaw: number
}>

export function PlayerCharacter({ asset, spawn }: { asset: CharacterAsset; spawn: CharacterSpawn }) {
  const get = useThree(state => state.get)
  useLayoutEffect(() => {
    const { scene, invalidate } = get()
    const placement = new Group()
    placement.name = 'Character spawn'
    placement.position.set(...spawn.position)
    placement.rotation.y = spawn.yaw
    placement.add(asset.model)
    // Attaching to the room includes the character in its close-up camera clearance.
    const room = scene.getObjectByName('NexTech') ?? scene
    const rig = scene.getObjectByName('NexTech lighting')
    function refreshShadows() {
      for (const light of rig?.children ?? []) {
        if (light instanceof DirectionalLight && light.castShadow) light.shadow.needsUpdate = true
      }
      invalidate()
    }
    room.add(placement)
    refreshShadows()
    return () => {
      placement.remove(asset.model)
      placement.removeFromParent()
      refreshShadows()
    }
  }, [asset, get, spawn])
  return null
}
