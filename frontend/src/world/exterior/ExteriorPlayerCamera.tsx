import { useFrame, useThree } from '@react-three/fiber'
import { useLayoutEffect, useRef } from 'react'
import { PerspectiveCamera, Vector3 } from 'three'
import { bindPlayerCameraInput } from '../../player/playerCameraInput'
import {
  characterLayer, type createPlayerLook, type PlayerPerspective, type PlayerTransform,
} from '../../player/playerCamera'
import { createCameraClearance, followPlayer } from '../../player/playerCameraFollow'
import { exteriorZoneName, readExteriorBoundaries } from './exteriorBoundaries'

export function ExteriorPlayerCamera({ player, look, perspective }: {
  player: PlayerTransform
  look: ReturnType<typeof createPlayerLook>
  perspective: PlayerPerspective
}) {
  const get = useThree(state => state.get)
  const update = useRef<((delta: number) => boolean) | null>(null)

  useLayoutEffect(() => {
    const { scene, gl, camera, invalidate } = get()
    if (!(camera instanceof PerspectiveCamera)) return
    if (perspective === 'first-person') camera.layers.disable(characterLayer)
    else camera.layers.enable(characterLayer)
    const canvas = gl.domElement
    const previousAction = canvas.style.touchAction
    canvas.style.touchAction = 'none'
    canvas.tabIndex = 0
    canvas.setAttribute('aria-label', 'Exterior navigation')
    const bounds = readExteriorBoundaries(scene)?.camera ?? []
    const zone = scene.getObjectByName(exteriorZoneName)
    let vegetationLoaded = zone?.userData.vegetationLoaded === true
    let doorRevision = zone?.userData.entranceDoors?.revision
    const clearance = createCameraClearance()
    const follow = followPlayer(camera, new Vector3(), player, perspective, look,
      perspective === 'third-person' ? {
        refresh: () => {
          const next = zone?.userData.vegetationLoaded === true
          const nextDoorRevision = zone?.userData.entranceDoors?.revision
          const changed = next !== vegetationLoaded || nextDoorRevision !== doorRevision
          doorRevision = nextDoorRevision
          vegetationLoaded = next
          return changed
        },
        distance: (pivot, back, desired, aspect) => clearance(bounds, pivot, back, desired, aspect),
      } : undefined)
    follow(0, true)

    const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)')
    update.current = delta => follow(delta, motionPreference.matches)
    const wake = () => invalidate()
    motionPreference.addEventListener('change', wake)
    const unbind = bindPlayerCameraInput(canvas, () => perspective,
      (mode, x, y) => { look.rotate(mode, x, y); invalidate() },
      factor => { look.zoom(factor); invalidate() })
    invalidate()
    return () => {
      unbind()
      update.current = null
      motionPreference.removeEventListener('change', wake)
      canvas.style.touchAction = previousAction
      canvas.removeAttribute('tabindex')
      canvas.removeAttribute('aria-label')
    }
  }, [get, look, perspective, player])

  useFrame(({ invalidate }, delta) => {
    if (update.current?.(delta)) invalidate()
  }, -1)
  return null
}
