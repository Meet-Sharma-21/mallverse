import { buildPlazaFurniture } from './plazaFurniture'
import { textureProfile } from './materials'
import { exteriorLayout } from './layout'
import { ExteriorSurfaces, type Point } from './surfaces'
import type { PlantingBed } from './vegetation'

export function buildArrival(scene: ExteriorSurfaces, connectedPortal = false) {
  const { building, canopy, entrance, plaza, approach, landscaping } = exteriorLayout
  const [west, east] = entrance.x
  const depth = entrance.outerZ - entrance.innerZ
  scene.box('paving', [0, -0.12, (plaza.z[0] + plaza.z[1]) / 2],
    [plaza.x[1] - plaza.x[0], 0.24, plaza.z[1] - plaza.z[0]])
  scene.box('paving', [0, -0.12, (entrance.innerZ + entrance.outerZ) / 2], [building.x[1] - building.x[0], 0.24, depth])
  for (const x of approach.x) scene.box('inlay', [x, 0.003, 61], [0.16, 0.006, 32])
  // Flush paving courses carry the eye towards the two door lanes.
  for (let z = plaza.z[0] + 2; z < plaza.z[1]; z += 2) {
    scene.box('inlay', [0, 0.001, z], [128, 0.002, 0.026])
  }

  if (connectedPortal) {
    // Open the Z = 40 vestibule portal into the Grand Atrium while preserving twin 3.6 m entrance lanes.
    scene.box('bronze', [0, entrance.height / 2, entrance.innerZ], [entrance.dividerWidth, entrance.height, 0.36], 0, 'divider')
  } else {
    scene.box('frame', [0, entrance.height / 2, entrance.innerZ - 0.12], [east - west, entrance.height, 0.24], 0, 'closure')
    for (const x of [-3, -1.4, 1.4, 3]) {
      scene.box('bronze', [x, entrance.height / 2, entrance.innerZ + 0.025], [0.06, entrance.height, 0.07])
    }
  }
  for (const x of [west, 0, east]) {
    const centre = x + Math.sign(x) * 0.16
    scene.box('bronze', [centre, entrance.height / 2, entrance.outerZ - 0.2],
      [x === 0 ? entrance.dividerWidth : 0.32, entrance.height, 0.4], 0, x === 0 ? 'divider' : 'jamb')
    if (x !== 0) {
      // End the return at the back of the 40 cm bronze jamb. Overlapping
      // their outside faces makes the reveals flicker at eye level.
      scene.box('copper', [centre, entrance.height / 2, entrance.innerZ + (depth - 0.4) / 2],
        [0.32, entrance.height, depth - 0.4], 0, 'jamb')
      scene.box('light', [x + Math.sign(x) * 0.12, entrance.height / 2, entrance.outerZ + 0.005],
        [0.034, entrance.height, 0.012])
    }
  }
  scene.box('copper', [0, entrance.height + 0.18, entrance.outerZ - depth / 2], [east - west, 0.36, depth], 0, 'jamb')

  // A shallow wing section twists up at both tips. The straight centre fascia carries the wordmark.
  const wing = (x: number) => Math.max(0, (Math.abs(x) - 5) / (canopy.x[1] - 5)) ** 1.7
  const section = (x: number, t: number, rise: number): Point => {
    const curve = wing(x)
    return [x, canopy.underside + curve * (1 + 1.5 * t) + rise,
      canopy.z[0] + t * (canopy.z[1] - canopy.z[0] - 2.2 * curve)]
  }
  const thickness = (x: number) => 1.5 - 1.02 * wing(x)
  for (let x: number = canopy.x[0]; x < canopy.x[1]; x++) {
    const b = x + 1, h = thickness(x), k = thickness(b)
    scene.quad('copper', section(x, 0, 0), section(b, 0, 0), section(b, 1, 0), section(x, 1, 0), 'canopy')
    scene.quad('bronze', section(x, 1, 0), section(b, 1, 0), section(b, 1, 0.14), section(x, 1, 0.14))
    scene.quad('reveal', section(x, 1, 0.14), section(b, 1, 0.14), section(b, 1, k - 0.08), section(x, 1, h - 0.08))
    scene.quad('bronze', section(x, 1, h - 0.08), section(b, 1, k - 0.08), section(b, 1, k), section(x, 1, h))
    scene.quad('limestone', section(x, 1, h), section(b, 1, k), section(b, 0, k), section(x, 0, h))
    scene.beam(x % 4 === 0 ? 'light' : 'bronze', section(x, 0.06, -0.035), section(x, 0.96, -0.035), 0.065)
  }
  for (const x of canopy.x) {
    scene.quad('bronze', section(x, 0, 0), section(x, 1, 0), section(x, 1, thickness(x)), section(x, 0, thickness(x)))
  }
  for (const [x, z] of canopy.supports) {
    const foot: Point = [x, 0.16, z]
    scene.box('limestone', [x, 0.12, z], [0.95, 0.24, 1.1], 0, 'support')
    scene.beam('bronze', foot, section(x - 2.6, 0.85, 0.1), 0.37, 0.5, 'support')
    scene.beam('bronze', foot, section(x + 2.6, 0.67, 0.1), 0.37, 0.5, 'support')
  }

  const beds: PlantingBed[] = []
  // Low planted islands have continuous seat edges. The outer pocket remains accessible around each bed.
  for (const pocket of landscaping) {
    const cx = (pocket.x[0] + pocket.x[1]) / 2
    for (const [offset, cz, length] of [[-2.4, 55, 32], [3.5, 65, 25]]) {
      const x = cx + offset * Math.sign(cx)
      const radius = 1.9, half = length / 2 - radius
      const rimHeight = 0.46, crestHeight = 0.57
      beds.push({ x, z: cz, halfLength: half, radius, rimHeight, crestHeight })
      scene.planterBounds(x, cz, half, radius)
      const rim: Point[] = []
      for (const end of [1, -1]) {
        for (let n = 0; n <= 10; n++) {
          const a = Math.PI * (n / 10 - 0.5) + (end < 0 ? Math.PI : 0)
          rim.push([x + end * half + Math.cos(a) * radius, 0, cz + Math.sin(a) * radius])
        }
      }
      let travel = 0
      const perimeter = rim.reduce((sum, p, i) => {
        const q = rim[(i + 1) % rim.length]
        return sum + Math.hypot(q[0] - p[0], q[2] - p[2])
      }, 0)
      const repeat = textureProfile('limestone')!.repeat
      const scale = Math.round(perimeter / repeat) * repeat / perimeter
      for (const [i, p] of rim.entries()) {
        const q = rim[(i + 1) % rim.length]
        const top = (v: Point): Point => [v[0], rimHeight, v[2]]
        const bed = (v: Point): Point => [x + (v[0] - x) * 0.95, rimHeight, cz + (v[2] - cz) * 0.73]
        const next = travel + Math.hypot(q[0] - p[0], q[2] - p[2]) * scale
        scene.quad('limestone', p, q, top(q), top(p), undefined,
          [[travel, 0], [next, 0], [next, rimHeight], [travel, rimHeight]])
        travel = next
        scene.quad('limestone', top(p), top(q), bed(q), bed(p))
        scene.quad('planting', bed(p), bed(q), [x, crestHeight, cz], [x, crestHeight, cz])
      }
      scene.box('copper', [x, 0.49, cz + radius + 0.17], [length * 0.56, 0.12, 0.55], 0, 'seating')
      for (const sign of [-1, 1]) scene.box('reveal', [x + sign * length * 0.23, 0.22, cz + radius], [0.36, 0.44, 0.56], 0, 'seating')
    }
  }
  buildPlazaFurniture(scene)
  return beds
}
