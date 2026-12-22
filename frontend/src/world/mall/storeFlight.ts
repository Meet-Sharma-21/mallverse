import { CatmullRomCurve3, MathUtils, PerspectiveCamera, Vector3 } from 'three'
import { createPlayerView, type PlayerPerspective } from '../../player/playerCamera.ts'
import type { DirectoryStoreRecord } from '../atrium/layout.ts'

export function frameStore(store: DirectoryStoreRecord, level: number, portrait: boolean) {
  const [x, z] = store.entrance
  const distance = portrait ? 13.5 : 10
  const side = store.faces === 'east' ? 1 : store.faces === 'west' ? -1 : 0
  const shot = new PerspectiveCamera(portrait ? 67 : 49)
  shot.position.set(x + side * distance, level + 2.85, side ? z + Math.sign(z) * 0.85 : z + distance)
  shot.lookAt(x, level + 1.98, z)
  return shot
}

// A straight run through the open centre of the west showroom portal.
// Use the gameplay rig itself to compose the last frame in either view.
export function showroomArrival(entrance: readonly [number, number, number], perspective: PlayerPerspective) {
  const [x, y, z] = entrance
  const player = { position: [x - 4.5, y, z], yaw: -Math.PI / 2 } as const
  const look = { yaw: player.yaw, pitch: -0.14, orbitDistance: 3.3 }
  const shot = new PerspectiveCamera()
  const view = createPlayerView()
  view.prepare(player, perspective, look)
  view.apply(shot, new Vector3(), perspective, look.orbitDistance)
  return { player, look, shot }
}

export function insideCourt(point: Vector3) {
  return Math.abs(point.x) < 18 && Math.abs(point.z) < 16 && Math.hypot(point.x, point.z) > 5
}

// Cross floor slabs only inside the open court. The arc keeps sightlines
// clear of the central fountain and pendants, including on a quick retarget.
export function galleryFlight(from: Vector3, to: Vector3) {
  const points = [from.clone()]
  if (from.distanceTo(to) > 3) {
    const start = Math.atan2(from.x, from.z)
    const angle = Math.atan2(to.x, to.z) - start
    const arc = Math.atan2(Math.sin(angle), Math.cos(angle))
    const steps = Math.max(1, Math.ceil(Math.abs(arc) / 0.65))
    for (let i = 0; i <= steps; i++) {
      const a = start + arc * i / steps
      const y = MathUtils.lerp(Math.max(from.y, 3.65), Math.max(to.y, 3.65), i / steps)
      const point = new Vector3(11.5 * Math.sin(a), y, 11.5 * Math.cos(a))
      if (point.distanceTo(points[points.length - 1]) > 0.5) points.push(point)
    }
  }
  points.push(to.clone())
  return new CatmullRomCurve3(points)
}
