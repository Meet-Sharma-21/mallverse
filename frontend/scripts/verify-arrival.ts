import assert from 'node:assert/strict'
import test from 'node:test'
import { Group, PerspectiveCamera, Quaternion, Scene, Vector3, type WebGLRenderer } from 'three'
import { createPlayerView } from '../src/player/playerCamera.ts'
import { prepareForView } from '../src/home/arrivalAtrium.ts'
import {
  advanceTravel, arrivalLook, arrivalTarget, atriumPresentation, atriumSpawn, canEnter, chapterAt, entranceZ, laneX, overlook, sampleArrival, storyLength,
} from '../src/home/arrivalPath.ts'

const aspects = [1440 / 900, 768 / 1024, 390 / 844, 844 / 390]
const channels = ['x', 'y', 'z', 'yaw', 'pitch', 'fov', 'anchor', 'shift', 'doors'] as const

function near(actual: number, expected: number, tolerance = 1e-8) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `Expected ${expected} ± ${tolerance}, got ${actual}`)
}

test('preserves the introduction, architecture lens and final atrium composition', () => {
  for (const aspect of aspects) {
    const wide = aspect > 1
    const intro = sampleArrival(0, aspect, 0)
    const opening = sampleArrival(0, aspect, 1)
    const architecture = sampleArrival(1, aspect, 1)
    const atrium = sampleArrival(5, aspect, 1)
    const lens = wide ? 46 : 60
    const shots = [
      [intro, wide ? 37 : 20, 5.5, wide ? 87 : 97, lens, wide ? -0.225 : -0.018],
      [opening, wide ? 32 : 17, 4.25, wide ? 83 : 94, lens, wide ? -0.225 : -0.018],
      [architecture, wide ? 7 : 4.8, 1.8, wide ? 72.5 : 74, lens, wide ? -0.31 : -0.033],
      [atrium, 7.7, 4.8, 15, wide ? 76 : 86, 0],
    ] as const
    for (const [pose, x, y, z, fov, shift] of shots) {
      near(pose.x, x)
      near(pose.y, y)
      near(pose.z, z)
      near(pose.fov, fov)
      near(pose.shift, shift)
      near(pose.doors, 0)
    }
    near(opening.anchor, wide ? Math.max(0.65, Math.min(0.735, 0.48 + 0.36 / aspect)) : 0.46)
    near(architecture.anchor, wide ? 0.69 : 0.5)
    near(atrium.anchor, 0.5)
    for (const pose of [intro, opening, architecture]) {
      near(pose.yaw, Math.atan2(pose.x, pose.z - 55))
      near(pose.pitch, 0)
    }
    near(atrium.yaw, Math.atan2(7.7, 15))
    near(atrium.pitch, Math.atan2(11 - 4.8, Math.hypot(7.7, 15)))
  }
})

test('the camera and lens have continuous first derivatives at every spline join', () => {
  const h = 1e-6
  for (const aspect of aspects) {
    for (const p of [1, 1.65, 2.12, 2.72, 3, 3.35, 3.45, 3.65, 3.8, 3.92, 4, 4.12, 4.53, 4.65, 4.87, 4.96, overlook, storyLength]) {
      const before = sampleArrival(p - h, aspect, 1)
      const here = sampleArrival(p, aspect, 1)
      const after = sampleArrival(p + h, aspect, 1)
      for (const key of channels) {
        const left = (here[key] - before[key]) / h
        const right = (after[key] - here[key]) / h
        assert.ok(Math.abs(left - right) < 0.005, `${aspect} at ${p} · ${key} slopes ${left}, ${right}`)
      }
    }
  }
})

test('approach and reveal velocity curves remain poised without reversal or wobble', () => {
  const h = 1e-3
  for (const aspect of aspects) {
    const speed = (p: number) => -(sampleArrival(p + h, aspect, 1).z - sampleArrival(p - h, aspect, 1).z) / (2 * h)
    // Strictly forward motion throughout 0..5, with a calmer poised pace across entranceZ than mid-approach/reveal.
    for (let i = 1; i < 500; i++) {
      assert.ok(speed(i / 100) > 0, `Backward Z drift at ${i / 100}`)
    }
    const midApproach = speed(1.5)
    const doorway = speed(3)
    const revealPeak = speed(4.1)
    assert.ok(doorway < midApproach * 0.35 && doorway < revealPeak * 0.3, `Expected poised doorway pace: ${doorway}`)
    assert.ok(speed(4.9) < revealPeak * 0.2, 'Expected silky deceleration into final atrium')
    assert.ok(speed(1) > 1 && Math.abs(speed(overlook)) < 0.05)
    // Quintic easing removes acceleration jumps at the opening and arrival endpoints.
    const accelStart = Math.abs(speed(0.01) - speed(0.002)) / 0.008
    assert.ok(accelStart < 25, `Expected gentle start acceleration, got ${accelStart}`)
  }
})

test('forward and reverse travel clear both glass leaves, vestibule, fixtures and fountain', () => {
  near(entranceZ, 45.12)
  near(laneX, 2.2)
  for (const aspect of aspects) {
    const steps = storyLength * 2000
    const forward = Array.from({ length: steps + 1 }, (_, i) => sampleArrival(i / 2000, aspect, 1))
    near(forward[6000].z, entranceZ)
    let opening = false
    let closing = false
    for (let i = steps; i >= 0; i--) {
      const p = i / 2000
      const pose = sampleArrival(p, aspect, 1)
      assert.deepEqual(pose, forward[i])
      const { x, y, z, doors } = pose
      assert.ok(channels.every(key => Number.isFinite(pose[key])))
      if (i < steps) {
        const next = forward[i + 1]
        assert.ok(Math.hypot(next.x - x, next.y - y, next.z - z) < 0.05, `Position jump at ${p}`)
        assert.ok(Math.abs(next.doors - doors) < 0.02, `Door jump at ${p}`)
      }
      assert.ok(doors >= 0 && doors <= 1)
      if (doors > 0 && doors < 1) {
        if (z > entranceZ) opening = true
        else closing = true
      }
      if (Math.abs(z - entranceZ) <= 1.5) near(doors, 1)
      if (z >= 40 && z <= entranceZ) {
        near(x, laneX)
        near(y, 1.7)
        assert.ok(x - 0.4 >= 1.79 && 4 - x >= 1.79)
      }
      // Both 3.6 m leaves include the jamb-facing frame and have a 90 mm track depth.
      for (const side of [-1, 1]) {
        const dx = Math.max(0, Math.abs(x - side * (laneX + doors * 3.6)) - 1.8)
        const dz = Math.max(0, Math.abs(z - entranceZ) - 0.045)
        assert.ok(Math.hypot(dx, dz) > 0.3, `Panel overlap at ${p}`)
        // South directory/ad pair, specimen trees and courtyard trees in atrium/layout.ts.
        assert.ok(Math.hypot(x - side * 6.4, z - 23.6) > 0.68 + 0.3, `Kiosk at ${p}`)
        assert.ok(Math.hypot(x - side * 9, z - 21) > 0.8 + 0.3, `Planter at ${p}`)
        assert.ok(Math.hypot(x - side * 15, z - 12.6) > 1.48 + 0.3, `Courtyard at ${p}`)
      }
      assert.ok(Math.hypot(x, z) > 4.25 + 0.3)
      if (z > 20) assert.notEqual(chapterAt(p), 'atrium')
    }
    assert.ok(opening && closing)
  }
})

test('architectural chapters follow the rendered journey, including a rapid reversal', () => {
  assert.deepEqual([0, 1, 3, 5, 5.12, 6].map(chapterAt),
    ['arrival', 'architecture', 'passage', 'atrium', 'atrium', 'atrium'])
  near(advanceTravel(1, 5, 10), advanceTravel(1, 5, 1 / 30))
  let travel = 0
  for (const target of [6, 0, 3, 0]) {
    for (let frame = 0; frame < 600 && travel !== target; frame++) {
      const next = advanceTravel(travel, target, 1 / 60)
      assert.ok(Math.abs(next - target) < Math.abs(travel - target))
      assert.ok(Math.abs(next - travel) < 0.2)
      if (next >= 2.9 && next <= 3.1) assert.equal(chapterAt(next), 'passage')
      travel = next
      if (target === 6 && travel >= 3) break
    }
    if (target !== 6) near(travel, target)
    near(advanceTravel(travel, travel, 1 / 60), travel)
  }
})

test('the last lens matches the actual player camera, with the character below the preceding frame', () => {
  for (const aspect of aspects) {
    const view = createPlayerView()
    const camera = new PerspectiveCamera(50, aspect)
    view.prepare(atriumSpawn, 'third-person', arrivalLook)
    view.apply(camera, new Vector3(), 'third-person', arrivalLook.orbitDistance)
    const end = sampleArrival(storyLength, aspect, 1)
    near(camera.position.distanceTo(new Vector3(end.x, end.y, end.z)), 0)
    near(camera.fov, end.fov)
    near(end.shift, 0)
    near(end.anchor, 0.5)
    const rotation = new Quaternion().setFromEuler(camera.rotation.clone().set(end.pitch, end.yaw, 0, 'YXZ'))
    near(Math.abs(camera.quaternion.dot(rotation)), 1)
    const high = sampleArrival(overlook, aspect, 1)
    camera.position.set(high.x, high.y, high.z)
    camera.rotation.set(high.pitch, high.yaw, 0, 'YXZ')
    camera.fov = high.fov
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld()
    const head = new Vector3(...atriumSpawn.position).setY(2)
    assert.ok(head.project(camera).y < -1)
  }
})

test('a failed character request settles onto the actual first-person lens', () => {
  const view = createPlayerView()
  const camera = new PerspectiveCamera()
  view.prepare(atriumSpawn, 'first-person', arrivalLook)
  view.apply(camera, new Vector3(), 'first-person', 0)
  const end = sampleArrival(storyLength, 1, 1, true)
  near(camera.position.distanceTo(new Vector3(end.x, end.y, end.z)), 0)
  near(camera.fov, end.fov)
})

test('a flick cannot bypass readiness and reversing cancels a pending entry', () => {
  for (const [plaza, room, rig, limit] of [
    [false, false, false, 0], [true, false, true, 1], [true, true, false, overlook],
  ] as const) {
    const target = arrivalTarget(storyLength, plaza, room, rig)
    assert.equal(target, limit)
    assert.equal(canEnter(storyLength, target, target), false)
    assert.equal(arrivalTarget(0, plaza, room, rig), 0)
  }
  assert.equal(canEnter(3, storyLength, storyLength), false)
  assert.equal(canEnter(storyLength, overlook, storyLength), false)
  assert.equal(canEnter(storyLength, storyLength, arrivalTarget(storyLength, true, true, true)), true)
})

test('retiring a visit suppresses late shader completion and rejection never opens the gate', async t => {
  const frames = new Map<number, FrameRequestCallback>()
  let id = 0
  Object.assign(globalThis, {
    requestAnimationFrame: (callback: FrameRequestCallback) => { frames.set(++id, callback); return id },
    cancelAnimationFrame: (key: number) => frames.delete(key),
  })
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'requestAnimationFrame')
    Reflect.deleteProperty(globalThis, 'cancelAnimationFrame')
  })
  const tick = () => {
    const pending = [...frames.values()]
    frames.clear()
    for (const callback of pending) callback(0)
  }
  const events: string[] = []
  const start = (compileAsync: () => Promise<void>) => prepareForView(
    { compileAsync } as unknown as WebGLRenderer, new Scene(), new PerspectiveCamera(), new Group(),
    () => events.push('capture'), () => events.push('ready'), () => events.push('failed'),
  )
  start(async () => {})()
  tick()
  assert.deepEqual(events, [])
  const stop = start(async () => {})
  tick()
  tick()
  stop()
  await Promise.resolve()
  assert.deepEqual(events, ['capture'])
  start(async () => { throw new Error('compile failed') })
  tick()
  tick()
  await Promise.resolve()
  assert.deepEqual(events, ['capture', 'capture', 'failed'])
})

test('atrium lettering follows the physical crossing and clears before the player takes control', () => {
  for (const progress of [0, 1, 3, 3.65, 3.88, 5.78, storyLength]) {
    assert.equal(atriumPresentation(progress).light, 0)
  }
  assert.equal(atriumPresentation(overlook).light, 1)
  const samples = Array.from({ length: 601 }, (_, step) => atriumPresentation(step / 100))
  for (let i = 1; i < samples.length; i++) {
    const { light, drift } = samples[i]
    assert.ok(light >= 0 && light <= 1 && drift >= samples[i - 1].drift && drift <= 1)
    assert.ok(Math.abs(light - samples[i - 1].light) < 0.03)
    assert.deepEqual(atriumPresentation(i / 100), samples[i])
  }
})
