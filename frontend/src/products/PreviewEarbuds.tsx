import { useFrame, useThree } from '@react-three/fiber'
import { useLayoutEffect, useRef } from 'react'
import { DirectionalLight, type AnimationClip, type Group } from 'three'
import type { InspectionMode } from './InspectionCamera'

import { closed, createHinge, open, seek } from './previewEarbudHinge'

export default function PreviewEarbuds({ model, clips, mode, reducedMotion }: {
  model: Group; clips: AnimationClip[]; mode: InspectionMode; reducedMotion: boolean
}) {
  const invalidate = useThree(state => state.invalidate)
  const hinge = useRef<ReturnType<typeof createHinge>>(undefined)
  const time = useRef(closed)
  const target = mode === 'entering' || mode === 'inspection' ? open : closed

  useLayoutEffect(() => {
    const playback = createHinge(model, clips)
    hinge.current = playback
    time.current = closed
    if (playback) seek(playback.mixer, playback.action, closed)
    return () => {
      playback?.mixer.stopAllAction()
      playback?.mixer.uncacheRoot(model)
      hinge.current = undefined
    }
  }, [model, clips])

  useLayoutEffect(() => { invalidate() }, [invalidate, target, reducedMotion])

  useFrame(({ scene }, delta) => {
    const playback = hinge.current
    const remaining = target - time.current
    if (!playback || remaining === 0) return
    const step = Math.min(0.05, delta) * (open - closed) / 0.68
    time.current = reducedMotion || Math.abs(remaining) <= step
      ? target : time.current + Math.sign(remaining) * step
    seek(playback.mixer, playback.action, time.current)
    for (const light of scene.children) {
      if (light instanceof DirectionalLight && light.castShadow) light.shadow.needsUpdate = true
    }
    if (time.current !== target) invalidate()
  })
  return null
}
