import { AnimationClip, AnimationMixer, Group, type AnimationAction } from 'three'

// The authored clip opens the lid here. Later tracks lift the buds and turn the case.
export const closed = 101 / 30
export const open = 145 / 30

export function createHinge(model: Group, clips: AnimationClip[]) {
  const hinge = clips.find(clip => clip.name === 'Animation')?.tracks.find(track => track.name === 'Top_9.quaternion')
  if (!hinge) return
  const mixer = new AnimationMixer(model)
  const action = mixer.clipAction(new AnimationClip('Preview lid', -1, [hinge]))
  action.play()
  action.paused = true
  return { mixer, action }
}

export function seek(mixer: AnimationMixer, action: AnimationAction, time: number) {
  action.time = time
  mixer.update(0)
}

export function earbudsInspectionModel(model: Group, clips: AnimationClip[]) {
  const envelope = new Group()
  envelope.add(model.clone(true))
  // The midpoint captures the rearward swing as well as the fully open pose.
  for (const time of [(closed + open) / 2, open]) {
    const pose = model.clone(true)
    const hinge = createHinge(pose, clips)
    if (!hinge) return
    seek(hinge.mixer, hinge.action, time)
    // The sampled transforms stay on this temporary clone for camera fitting.
    envelope.add(pose)
  }
  return envelope
}

