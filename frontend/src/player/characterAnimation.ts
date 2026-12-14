import {
  AnimationMixer, MathUtils, Quaternion, QuaternionKeyframeTrack, SkinnedMesh, Vector3,
  type AnimationClip, type Group,
} from 'three'

export type LocomotionState = 'stationary' | 'walking' | 'running'

const fadeDuration = 0.25
const locomotionClips = { walking: 'walk', running: 'run' } as const
const movingStates = ['walking', 'running'] as const

function prepareClip(source: AnimationClip, model: Group) {
  const clip = source.clone()
  const stationaryHips = model.getObjectByName('Hips')?.position
  const firstRotation = new Quaternion()
  const keyRotation = new Quaternion()
  for (const track of clip.tracks) {
    const { times, values } = track
    const lastTime = times[times.length - 1]
    if (track.name === 'Hips.position' && stationaryHips) {
      const last = values.length - 3
      // Recenter the horizontal track and remove its small end-to-start drift.
      // Keep its local sway and vertical motion in the authored bone space.
      for (const axis of [0, 2]) {
        const start = values[axis]
        const end = values[last + axis]
        for (let i = 0; i < times.length; i++) {
          const centre = MathUtils.lerp(start, end, times[i] / lastTime)
          values[i * 3 + axis] += stationaryHips.getComponent(axis) - centre
        }
      }
      for (let i = 0; i < times.length; i++) {
        const seam = MathUtils.smoothstep(times[i], lastTime - 0.1, lastTime)
        values[i * 3 + 1] = MathUtils.lerp(values[i * 3 + 1], values[1], seam)
      }
    } else if (track instanceof QuaternionKeyframeTrack) {
      // The authored first and last rotations differ slightly. Close the loop
      // over its final keys instead of snapping at the repeat boundary.
      firstRotation.fromArray(values).normalize()
      for (let i = times.length - 1; i > 0 && times[i] > lastTime - 0.1; i--) {
        const seam = MathUtils.smoothstep(times[i], lastTime - 0.1, lastTime)
        keyRotation.fromArray(values, i * 4).normalize().slerp(firstRotation, seam).toArray(values, i * 4)
      }
    }
  }
  return clip
}

function createFloorContact(model: Group) {
  const point = new Vector3()
  const inverse = model.matrixWorld.clone().invert()
  const soles: { mesh: SkinnedMesh; vertices: number[] }[] = []
  model.traverse(object => {
    if (!(object instanceof SkinnedMesh)) return
    const cells = new Map<string, { index: number; y: number }>()
    const count = object.geometry.attributes.position.count
    for (let index = 0; index < count; index++) {
      object.getVertexPosition(index, point).applyMatrix4(object.matrixWorld).applyMatrix4(inverse)
      if (point.y > 0.055) continue
      // Keep the lowest sole vertex in each 1.5 cm cell. Skin only these
      // samples per frame, including heel and toe contact as the feet roll.
      const key = `${Math.floor(point.x / 0.015)}:${Math.floor(point.z / 0.015)}`
      if (point.y < (cells.get(key)?.y ?? Infinity)) cells.set(key, { index, y: point.y })
    }
    if (cells.size) soles.push({ mesh: object, vertices: [...cells.values()].map(cell => cell.index) })
  })
  const floorY = model.position.y
  return (runningWeight: number) => {
    model.position.y = floorY
    model.updateMatrixWorld(true)
    let lowest = Infinity
    for (const { mesh, vertices } of soles) {
      for (const index of vertices) {
        mesh.getVertexPosition(index, point).applyMatrix4(mesh.matrixWorld)
        lowest = Math.min(lowest, point.y)
      }
    }
    if (!Number.isFinite(lowest)) return
    const floor = model.parent?.matrixWorld.elements[13] ?? 0
    const height = lowest - floor
    // Walking keeps the lower shoe at floor level. A run retains its authored
    // flight, scaled by its blend weight during transitions.
    const airborne = MathUtils.clamp(height, 0, 0.15 * runningWeight)
    model.position.y += airborne - height
    model.updateMatrixWorld(true)
  }
}

export function createCharacterAnimation(model: Group, clips: readonly AnimationClip[]) {
  const mixer = new AnimationMixer(model)
  const floorY = model.position.y
  function loadAction(state: (typeof movingStates)[number]) {
    const source = clips.find(clip => clip.name === locomotionClips[state])
    return source ? mixer.clipAction(prepareClip(source, model)).setEffectiveWeight(0) : undefined
  }
  const actions = { walking: loadAction('walking'), running: loadAction('running') }
  let state: LocomotionState = 'stationary'
  let elapsed = fadeDuration
  let initialWeights = [0, 0]
  let ground: ReturnType<typeof createFloorContact> | undefined

  return {
    get active() { return state !== 'stationary' || elapsed < fadeDuration },

    setState(next: LocomotionState) {
      const target = next === 'stationary' ? undefined : actions[next]
      const resolved = target ? next : 'stationary'
      if (state === resolved) return
      const previous = state === 'stationary' ? undefined : actions[state]
      if (target && !target.isScheduled()) {
        ground ??= createFloorContact(model)
        target.reset().setEffectiveWeight(0).play()
        if (previous) target.time = previous.time / previous.getClip().duration * target.getClip().duration
      }
      initialWeights = movingStates.map(key => actions[key]?.getEffectiveWeight() ?? 0)
      state = resolved
      elapsed = 0
    },

    update(delta: number, playbackRate = 1) {
      elapsed = Math.min(fadeDuration, elapsed + delta)
      const mix = MathUtils.smoothstep(elapsed, 0, fadeDuration)
      movingStates.forEach((key, index) => {
        const action = actions[key]
        if (!action?.isScheduled()) return
        action.setEffectiveTimeScale(playbackRate)
        action.setEffectiveWeight(MathUtils.lerp(initialWeights[index], Number(state === key), mix))
      })
      mixer.update(delta)
      if (elapsed === fadeDuration) {
        for (const key of movingStates) if (key !== state && actions[key]?.isScheduled()) actions[key].stop()
      }
      if (state === 'stationary' && elapsed === fadeDuration) {
        model.position.y = floorY
        model.updateMatrixWorld(true)
      } else {
        ground?.(actions.running?.getEffectiveWeight() ?? 0)
      }
    },

    dispose() {
      mixer.stopAllAction()
      mixer.uncacheRoot(model)
    },
  }
}
