import assert from 'node:assert/strict'
import test from 'node:test'
import { Texture, Vector3 } from 'three'
import { exteriorLayout } from '../src/world/exterior/layout.ts'
import { firstPersonFov, thirdPersonFov } from '../src/player/playerCamera.ts'
import { loadSurfaceImages, surfaceMap } from '../src/world/nextech/surfaceMaps.ts'
import { galleryFlight, insideCourt, showroomArrival } from '../src/world/mall/storeFlight.ts'

test('cross-floor flights stay in the open court at every slab and miss the fountain', () => {
  const levels = exteriorLayout.building.levels
  const shots = levels.flatMap(y => [
    [-20, -20.85], [20, 20.85], [0, -17], [-16.5, 20.85], [16.5, -20.85],
  ].map(([x, z]) => new Vector3(x, y + 2.85, z)))
  for (const from of shots) for (const to of shots) {
    const curve = galleryFlight(from, to)
    assert.ok(curve.getPointAt(0).distanceTo(from) < 0.001)
    assert.ok(curve.getPointAt(1).distanceTo(to) < 0.001)
    for (const point of curve.getSpacedPoints(80)) {
      assert.ok(Math.hypot(point.x, point.z) > 5)
      if (levels.some(y => Math.abs(y - point.y) < 1.2)) {
        assert.ok(insideCourt(point), 'slab crossing at ' + point.toArray())
      }
    }
  }
})

test('both camera modes arrive in the same aisle facing the showroom', () => {
  const entrance = [-30, 0, -20] as const
  const first = showroomArrival(entrance, 'first-person')
  const third = showroomArrival(entrance, 'third-person')
  assert.deepEqual(first.player, third.player)
  assert.deepEqual(first.look, third.look)
  assert.equal(first.shot.fov, firstPersonFov)
  assert.equal(third.shot.fov, thirdPersonFov)
  for (const { shot } of [first, third]) {
    assert.ok(shot.position.x < entrance[0])
    assert.equal(shot.position.z, entrance[2])
    assert.ok(shot.getWorldDirection(new Vector3()).x < -0.98)
    assert.equal(insideCourt(shot.position), false)
  }
})

test('a connected showroom reuses decoded surfaces and disposes only its own handles', async () => {
  const metal = new Texture()
  const shared = new Map<string, Promise<Texture>>()
  for (const path of ['metal009/Metal009_1K-JPG', 'marble016/Marble016_2K-JPG']) {
    for (const channel of ['Color', 'NormalGL', 'Roughness', 'Metalness']) {
      shared.set(path + '_' + channel + '.jpg', Promise.resolve(metal))
    }
  }
  const maps = await loadSurfaceImages(shared)
  assert.ok(maps.metal)
  const handle = surfaceMap(maps.metal.color, 1, true)
  assert.notEqual(handle, metal)
  assert.equal(handle.source, metal.source)
  let released = false
  metal.addEventListener('dispose', () => { released = true })
  handle.dispose()
  assert.equal(released, false)
  metal.dispose()
})
