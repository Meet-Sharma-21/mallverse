import { useFrame, useThree } from '@react-three/fiber'
import { useLayoutEffect, useRef, type RefObject } from 'react'
import { MathUtils, PerspectiveCamera } from 'three'
import { characterLayer, playerCameraNear } from '../player/playerCamera'
import type { buildExterior } from '../world/exterior/architecture'
import type { ArrivalTrack } from './Arrival'
import { advanceTravel, arrivalTarget, canEnter, overlook, sampleArrival, storyLength } from './arrivalPath'

export type ArrivalProps = {
  track: ArrivalTrack
  prepare: boolean
  playing: boolean
  present: (progress: number, blocked: boolean) => void
  enter: () => void
  fail: () => void
}

type CameraProps = Pick<ArrivalProps, 'track' | 'present' | 'enter'> & {
  doors: RefObject<ReturnType<typeof buildExterior>['doors'] | null>
  onReveal: (visible: boolean) => void
  plazaReady: boolean
  atriumReady: boolean
  characterReady: boolean
  firstPerson: boolean
  reducedMotion: boolean
}

export default function ArrivalScene({
  track, present, enter, doors, onReveal, plazaReady, atriumReady, characterReady, firstPerson, reducedMotion,
}: CameraProps) {
  const invalidate = useThree(state => state.invalidate)
  const intro = useRef(0)
  const lift = useRef(0)
  const guide = useRef(0)
  const travel = useRef(0)
  const completed = useRef(false)
  const still = reducedMotion || track.direct

  useLayoutEffect(() => {
    return track.subscribe(() => invalidate())
  }, [invalidate, track])

  // An asynchronous state update alone need not invalidate a demand canvas.
  useLayoutEffect(() => {
    invalidate()
  }, [invalidate, plazaReady, atriumReady, characterReady, still])

  useFrame(({ camera, gl, size }, delta) => {
    if (completed.current || !(camera instanceof PerspectiveCamera) || !size.height || !size.width) return
    const requested = track.read()
    const target = arrivalTarget(requested, plazaReady, atriumReady, characterReady)
    const dt = Math.min(delta, 0.05)
    if (still) {
      // Keep the poster until the first playable frame. No forced camera tour.
      travel.current = guide.current = target === storyLength ? storyLength : 0
    } else if (guide.current !== target || travel.current !== target) {
      guide.current = advanceTravel(guide.current, target, dt)
      travel.current = MathUtils.damp(travel.current, guide.current, 27, dt)
      // The quintic exit has less than one pixel of movement remaining
      // here. Give control to the player without waiting out a damping tail.
      if (target === storyLength && travel.current > storyLength - 0.025) travel.current = target
      else if (guide.current === target && Math.abs(travel.current - target) < 0.0001) travel.current = target
      else invalidate()
    } else if (plazaReady && target === 0 && intro.current < 1) {
      intro.current = Math.min(1, intro.current + dt / 5.5)
      invalidate()
    }

    const progress = travel.current
    const aspect = size.width / size.height
    const pose = sampleArrival(progress, aspect, intro.current, firstPerson)
    const waiting = target < requested && (still ? requested === storyLength : target === progress)
    // Only move while there is real preparation work. Ease the skylight
    // framing out within the regular descent, never extend the handoff.
    if (still || progress <= 4 || progress === storyLength) lift.current = 0
    else if (waiting && progress === overlook && lift.current < 1) {
      lift.current = Math.min(1, lift.current + dt / 4)
      invalidate()
    }
    const sunlight = MathUtils.smootherstep(lift.current, 0, 1)
      * (1 - MathUtils.smootherstep(Math.abs(progress - overlook), 0, 1))
    camera.position.set(pose.x, pose.y + 0.36 * sunlight, pose.z)
    camera.rotation.set(pose.pitch + 0.07 * sunlight, pose.yaw, 0, 'YXZ')
    camera.fov = pose.fov - 2.5 * sunlight
    camera.near = playerCameraNear
    if (progress === storyLength) camera.clearViewOffset()
    else camera.setViewOffset(aspect, 1, (0.5 - pose.anchor) * aspect, pose.shift, aspect, 1)
    doors.current?.present(pose.doors, 0.28 + 0.72 * MathUtils.smoothstep(pose.z, 55, 72))

    const reveal = progress >= overlook && characterReady && !firstPerson
    if (reveal !== camera.layers.isEnabled(characterLayer)) {
      camera.layers.toggle(characterLayer)
      onReveal(reveal)
    }
    gl.domElement.classList.toggle('arrival-ready', plazaReady && !still)
    present(still ? requested : progress, waiting)
    if (canEnter(requested, progress, target)) {
      completed.current = true
      enter()
    }
  }, -1)
  return null
}
