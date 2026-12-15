import { useEffect, useState } from 'react'
import {
  Box3, Cache, Quaternion, SkinnedMesh, Texture, Vector3,
  type AnimationClip, type BufferGeometry, type Group, type Material, type Skeleton,
} from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createCharacterAnimation } from './characterAnimation'
import { characterLayer } from './playerCamera'

export const nexTechCharacterUrl = `${import.meta.env.BASE_URL}models/characters/man-in-t-shirt-rigged.glb`

export type CharacterAsset = Readonly<{
  model: Group
  clips: readonly AnimationClip[]
  animation: ReturnType<typeof createCharacterAnimation>
  dispose: () => void
}>

async function loadCharacter(url: string, signal: AbortSignal): Promise<CharacterAsset> {
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error(`Character request returned ${response.status}`)
  const bytes = await response.arrayBuffer()
  signal.throwIfAborted()
  const { scene: model, animations: clips } = await new GLTFLoader().parseAsync(bytes, '')
  const meshes: SkinnedMesh[] = []
  const geometries = new Set<BufferGeometry>()
  const skeletons = new Set<Skeleton>()
  const materials = new Set<Material>()
  const textures = new Set<Texture>()
  const bitmaps = new Set<ImageBitmap>()
  let animation: CharacterAsset['animation'] | undefined
  model.traverse(object => {
    if (!(object instanceof SkinnedMesh)) return
    meshes.push(object)
    geometries.add(object.geometry)
    skeletons.add(object.skeleton)
    for (const material of [object.material].flat()) {
      materials.add(material)
      for (const value of Object.values(material)) {
        if (!(value instanceof Texture)) continue
        textures.add(value)
        if (typeof ImageBitmap !== 'undefined' && value.image instanceof ImageBitmap) bitmaps.add(value.image)
      }
    }
  })
  function dispose() {
    model.removeFromParent()
    animation?.dispose()
    for (const skeleton of skeletons) skeleton.dispose()
    for (const geometry of geometries) geometry.dispose()
    for (const material of materials) material.dispose()
    for (const texture of textures) texture.dispose()
    if (!Cache.enabled) for (const bitmap of bitmaps) bitmap.close()
    model.clear()
  }

  try {
    signal.throwIfAborted()
    if (!meshes.length) throw new Error('Character skin is missing')
    model.updateMatrixWorld(true)
    // Relax the authored A-pose in model space. The animation clips remain intact.
    for (const [name, angle] of [['LeftArm', -0.32], ['RightArm', 0.32]] as const) {
      const arm = model.getObjectByName(name)
      if (!arm?.parent) continue
      const axis = new Vector3(0, 0, 1).applyQuaternion(arm.parent.getWorldQuaternion(new Quaternion()).invert())
      arm.quaternion.premultiply(new Quaternion().setFromAxisAngle(axis, angle))
    }
    for (const mesh of meshes) {
      mesh.layers.set(characterLayer)
      mesh.castShadow = true
      mesh.receiveShadow = true
    }
    model.updateMatrixWorld(true)
    // Measure the skinned pose in metres and put its lowest sole on the floor.
    const bounds = new Box3().setFromObject(model, true)
    model.position.y -= bounds.min.y
    model.name = 'Showroom character'
    model.updateMatrixWorld(true)
    animation = createCharacterAnimation(model, clips)
    return { model, clips, animation, dispose }
  } catch (error) {
    dispose()
    throw error
  }
}

// The showroom view owns one rig. Its canvas can unmount for inspection without
// losing the pose or reloading assets. Leaving the view releases the whole rig.
export function useCharacterAsset(url: string | null) {
  const [state, setState] = useState<{ url: string; asset: CharacterAsset | null; failed: boolean } | null>(null)
  useEffect(() => {
    if (!url) return
    const controller = new AbortController()
    let character: CharacterAsset | undefined
    // Strict Mode discards its first mount before the queued load starts.
    queueMicrotask(() => {
      if (controller.signal.aborted) return
      void loadCharacter(url, controller.signal).then(asset => {
        if (controller.signal.aborted) { asset.dispose(); return }
        character = asset
        setState({ url, asset, failed: false })
      }).catch(() => {
        if (!controller.signal.aborted) setState({ url, asset: null, failed: true })
      })
    })
    return () => {
      controller.abort()
      // Give the unmounting canvas time to detach the rig from its scene.
      const retired = character
      if (retired) setTimeout(retired.dispose, 0)
    }
  }, [url])
  return state?.url === url ? state : null
}
