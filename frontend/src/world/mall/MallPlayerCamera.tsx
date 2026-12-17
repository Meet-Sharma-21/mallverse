import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { PerspectiveCamera, Vector3 } from 'three'
import { bindPlayerCameraInput } from '../../player/playerCameraInput'
import {
  characterLayer, type createPlayerLook, type PlayerPerspective, type PlayerTransform,
} from '../../player/playerCamera'
import { createCameraClearance, followPlayer, type CameraObstacle } from '../../player/playerCameraFollow'
import { exteriorZoneName, readExteriorBoundaries } from '../exterior/exteriorBoundaries'

export function MallPlayerCamera({
  player,
  look,
  perspective,
  pointerLockMode,
  onPointerLockChange,
  getExtraCameraBounds,
}: {
  player: PlayerTransform
  look: ReturnType<typeof createPlayerLook>
  perspective: PlayerPerspective
  pointerLockMode: boolean
  onPointerLockChange: (locked: boolean) => void
  getExtraCameraBounds?: () => readonly CameraObstacle[]
}) {
  const get = useThree(state => state.get)
  const update = useRef<((delta: number) => boolean) | null>(null)
  const pointerLockRef = useRef(pointerLockMode)
  const pointerLockCbRef = useRef(onPointerLockChange)
  const extraBoundsRef = useRef(getExtraCameraBounds)

  useEffect(() => {
    pointerLockRef.current = pointerLockMode
    if (!pointerLockMode && document.pointerLockElement) {
      try { document.exitPointerLock?.() } catch { /* ignore */ }
    }
  }, [pointerLockMode])

  useEffect(() => {
    pointerLockCbRef.current = onPointerLockChange
  }, [onPointerLockChange])

  useEffect(() => {
    extraBoundsRef.current = getExtraCameraBounds
  }, [getExtraCameraBounds])

  useLayoutEffect(() => {
    const { scene, gl, camera, invalidate } = get()
    if (!(camera instanceof PerspectiveCamera)) return
    if (perspective === 'first-person') camera.layers.disable(characterLayer)
    else camera.layers.enable(characterLayer)

    const canvas = gl.domElement
    const previousAction = canvas.style.touchAction
    canvas.style.touchAction = 'none'
    canvas.tabIndex = 0
    canvas.setAttribute('aria-label', 'Mall exploration camera')

    const zone = scene.getObjectByName(exteriorZoneName)
    let vegetationLoaded = zone?.userData.vegetationLoaded === true
    let doorRevision = zone?.userData.entranceDoors?.revision
    let combinedBounds: CameraObstacle[] = []
    let lastExtraLength = -1

    const refreshCombinedBounds = () => {
      const extBounds = readExteriorBoundaries(scene)?.camera ?? []
      const extra = extraBoundsRef.current?.() ?? []
      combinedBounds = extra.length ? [...extBounds, ...extra] : [...extBounds]
      lastExtraLength = extra.length
    }
    refreshCombinedBounds()

    const clearance = createCameraClearance()
    const follow = followPlayer(
      camera,
      new Vector3(),
      player,
      perspective,
      look,
      perspective === 'third-person'
        ? {
            refresh: () => {
              const nextVeg = zone?.userData.vegetationLoaded === true
              const nextDoorRev = zone?.userData.entranceDoors?.revision
              const extraLen = extraBoundsRef.current?.().length ?? 0
              const boundsChanged = nextVeg !== vegetationLoaded || extraLen !== lastExtraLength
              const movedDoor = nextDoorRev !== doorRevision
              vegetationLoaded = nextVeg
              doorRevision = nextDoorRev
              if (boundsChanged) refreshCombinedBounds()
              return boundsChanged || movedDoor
            },
            distance: (pivot, back, desired, aspect) => clearance(combinedBounds, pivot, back, desired, aspect),
          }
        : undefined,
    )
    follow(0, true)

    const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)')
    update.current = delta => follow(delta, motionPreference.matches)
    const wake = () => invalidate()
    motionPreference.addEventListener('change', wake)

    const unbind = bindPlayerCameraInput(
      canvas,
      () => perspective,
      (mode, x, y) => {
        look.rotate(mode, x, y)
        invalidate()
      },
      factor => {
        look.zoom(factor)
        invalidate()
      },
      {
        pointerLock: () => pointerLockRef.current,
        onPointerLockChange: locked => pointerLockCbRef.current(locked),
      },
    )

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
