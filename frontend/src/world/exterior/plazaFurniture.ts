import type { ExteriorSolid } from './exteriorBoundaries'
import type { Finish } from './materials'
import type { ExteriorSurfaces, Point } from './surfaces'

type Section = readonly [height: number, width: number, depth: number, corner: number]

/** Rounded sections share the existing surface batches, including their metre-based UVs. */
function shell(scene: ExteriorSurfaces, finish: Finish, x: number, z: number, sections: readonly Section[]) {
  const rings = sections.map(([height, width, depth, radius]) => {
    const ring: Point[] = []
    for (let corner = 0; corner < 4; corner++) {
      const centerX = x + (corner === 0 || corner === 3 ? 1 : -1) * (width / 2 - radius)
      const centerZ = z + (corner < 2 ? 1 : -1) * (depth / 2 - radius)
      for (let step = 0; step <= 3; step++) {
        const angle = (corner + step / 3) * Math.PI / 2
        ring.push([centerX + radius * Math.cos(angle), height, centerZ + radius * Math.sin(angle)])
      }
    }
    return ring
  })
  for (let row = 1; row < rings.length; row++) {
    const bottom = rings[row - 1], top = rings[row]
    for (let i = 0; i < top.length; i++) {
      const next = (i + 1) % top.length
      scene.quad(finish, bottom[i], bottom[next], top[next], top[i])
    }
  }
  const top = rings[rings.length - 1]
  const center: Point = [x, top[0][1], z]
  for (let i = 0; i < top.length / 2; i++) {
    scene.quad(finish, top[i * 2], center, top[(i * 2 + 2) % top.length], top[i * 2 + 1])
  }
}

function blocker(scene: ExteriorSurfaces, kind: ExteriorSolid, x: number, z: number,
  width: number, height: number, depth: number,
) {
  scene.block(kind, [x, height / 2, z], [width, height, depth])
}

function bench(scene: ExteriorSurfaces, x: number, z: number) {
  for (const offset of [-0.84, 0.84]) {
    shell(scene, 'limestone', x + offset, z, [[0, 0.26, 0.56, 0.06],
      [0.045, 0.27, 0.57, 0.065], [0.34, 0.18, 0.47, 0.05], [0.405, 0.24, 0.50, 0.055]])
    scene.beam('copper', [x + offset, 0.22, z - 0.19], [x + offset, 0.86, z - 0.255], 0.065)
    scene.beam('bronze', [x + offset, 0.43, z - 0.24], [x + offset, 0.66, z + 0.16], 0.042)
    shell(scene, 'bronze', x + offset, z + 0.015, [[0.65, 0.082, 0.35, 0.024], [0.69, 0.072, 0.34, 0.021]])
  }
  for (const offset of [-0.185, -0.062, 0.062, 0.185]) {
    shell(scene, 'copper', x, z + offset, [[0.408, 2.38, 0.101, 0.046],
      [0.42, 2.42, 0.113, 0.051], [0.46, 2.38, 0.101, 0.046]])
  }
  for (const y of [0.65, 0.76, 0.865]) {
    shell(scene, 'copper', x, z - 0.265, [[y, 2.37, 0.06, 0.026],
      [y + 0.025, 2.41, 0.068, 0.03], [y + 0.065, 2.37, 0.06, 0.027]])
  }
  blocker(scene, 'bench', x, z, 2.42, 0.49, 0.58)
  scene.block('bench', [x, 0.70, z - 0.265], [2.41, 0.46, 0.08])
}

function bollard(scene: ExteriorSurfaces, x: number, z: number) {
  shell(scene, 'bronze', x, z, [[0, 0.29, 0.29, 0.145], [0.055, 0.29, 0.29, 0.145],
    [0.085, 0.205, 0.205, 0.1025]])
  shell(scene, 'frame', x, z, [[0.055, 0.205, 0.205, 0.1025], [0.82, 0.163, 0.163, 0.0815]])
  shell(scene, 'bronze', x, z, [[0.80, 0.174, 0.174, 0.087], [0.845, 0.174, 0.174, 0.087],
    [0.86, 0.14, 0.14, 0.07]])
  blocker(scene, 'bollard', x, z, 0.29, 0.86, 0.29)
}

function pathwayMarker(scene: ExteriorSurfaces, x: number, z: number, side: number) {
  shell(scene, 'limestone', x, z, [[0, 0.31, 0.24, 0.047], [0.12, 0.28, 0.21, 0.037]])
  shell(scene, 'frame', x, z, [[0.11, 0.165, 0.14, 0.024], [1.04, 0.165, 0.14, 0.024],
    [1.07, 0.145, 0.12, 0.021]])
  // A narrow inset on the approach-facing side. The existing emissive finish
  // reads as a warm marker in daylight without adding a light to the scene.
  scene.box('bronze', [x - side * 0.082, 0.84, z], [0.018, 0.29, 0.073])
  scene.box('light', [x - side * 0.093, 0.84, z], [0.008, 0.235, 0.039])
  blocker(scene, 'path-light', x, z, 0.31, 1.07, 0.24)
}

function bin(scene: ExteriorSurfaces, x: number, z: number) {
  shell(scene, 'frame', x, z, [[0, 0.41, 0.38, 0.13], [0.08, 0.46, 0.42, 0.14]])
  shell(scene, 'copper', x, z, [[0.075, 0.45, 0.41, 0.135], [0.17, 0.52, 0.46, 0.15],
    [0.69, 0.51, 0.46, 0.15]])
  scene.box('reveal', [x, 0.75, z + 0.063], [0.37, 0.13, 0.295])
  for (const side of [-1, 1]) {
    shell(scene, 'frame', x + side * 0.212, z, [[0.68, 0.087, 0.446, 0.03],
      [0.85, 0.087, 0.42, 0.027]])
  }
  shell(scene, 'bronze', x, z, [[0.835, 0.513, 0.46, 0.15], [0.873, 0.49, 0.44, 0.14]])
  blocker(scene, 'waste-bin', x, z, 0.52, 0.873, 0.46)
}

// Small monoline lettering for the plaza signs. Coordinates are relative to
// each glyph's cap height and keep the labels in the existing geometry batch.
const lettering: Record<string, string> = {
  A:'00 25 40|13 33', C:'44 35 15 04 01 10 30 41', D:'00 05 25 44 41 20 00',
  E:'45 05 00 40|03 33', G:'44 35 15 04 01 10 30 41 43 23', I:'05 45|25 20|00 40',
  L:'05 00 40', M:'00 05 23 45 40', N:'00 05 40 45', O:'10 01 04 15 35 44 41 30 10',
  P:'00 05 35 44 43 32 02', R:'00 05 35 44 43 32 02|22 40', S:'44 35 15 04 03 42 41 30 10 01',
  T:'05 45|25 20', V:'05 20 45', Y:'05 23 45|23 20',
  '1':'14 25 20|10 30', '2':'04 15 35 44 43 00 40', '3':'05 45 23 42 41 30 00',
}

function label(scene: ExteriorSurfaces, text: string, x: number, y: number, z: number, height: number) {
  const unit = height / 5
  const half = unit * 0.29
  const start = x - (text.length * 6 - 2) * unit / 2
  for (const [index, char] of [...text].entries()) {
    const paths = lettering[char]?.split('|') ?? []
    for (const path of paths) {
      const points = path.split(' ')
      for (let i = 1; i < points.length; i++) {
        const [a, b] = points.slice(i - 1, i + 1).map(point =>
          [start + (index * 6 + Number(point[0])) * unit, y + Number(point[1]) * unit])
        const length = Math.hypot(b[0] - a[0], b[1] - a[1])
        const dx = (b[1] - a[1]) / length * half, dy = (a[0] - b[0]) / length * half
        scene.quad('light', [a[0] - dx, a[1] - dy, z], [b[0] - dx, b[1] - dy, z],
          [b[0] + dx, b[1] + dy, z], [a[0] + dx, a[1] + dy, z])
      }
    }
  }
}

function directory(scene: ExteriorSurfaces, x: number, z: number) {
  shell(scene, 'limestone', x, z, [[0, 1.24, 0.46, 0.12], [0.14, 1.19, 0.42, 0.105]])
  shell(scene, 'bronze', x, z, [[0.13, 1.13, 0.24, 0.047], [1.99, 1.13, 0.24, 0.047],
    [2.04, 1.06, 0.19, 0.034]])
  scene.box('reveal', [x, 1.14, z + 0.121], [1.01, 1.70, 0.012])
  const face = z + 0.13
  label(scene, 'MALLVERSE', x, 1.78, face, 0.072)
  label(scene, 'MALL PLAN', x, 1.63, face, 0.05)
  const floors = ['3 DINING', '2 DESIGN', '1 STYLE', 'G ARRIVAL']
  floors.forEach((floor, index) => {
    const y = 1.40 - index * 0.19
    scene.box('bronze', [x, y - 0.04, face], [0.72, 0.005, 0.008])
    label(scene, floor, x, y, face + 0.006, 0.052)
  })
  label(scene, 'ENTRY CLOSED', x, 0.49, face, 0.046)
  blocker(scene, 'wayfinding', x, z, 1.24, 2.04, 0.46)
}

function directionSign(scene: ExteriorSurfaces, x: number, z: number, side: number) {
  shell(scene, 'bronze', x, z, [[0, 0.23, 0.22, 0.045], [0.12, 0.19, 0.18, 0.035]])
  scene.box('frame', [x, 0.77, z], [0.091, 1.5, 0.088])
  shell(scene, 'bronze', x, z, [[1.38, 1.15, 0.13, 0.055], [1.63, 1.15, 0.13, 0.055]])
  scene.box('reveal', [x, 1.505, z + 0.064], [1.04, 0.17, 0.012])
  label(scene, 'ENTRANCE', x + side * -0.06, 1.47, z + 0.073, 0.075)
  const arrow = x + side * 0.398, face = z + 0.074
  // Forward from the south-facing sign is north toward the entrance.
  scene.quad('light', [arrow - 0.043, 1.50, face], [arrow, 1.55, face],
    [arrow + 0.043, 1.50, face], [arrow, 1.515, face])
  scene.box('light', [arrow, 1.493, face], [0.013, 0.063, 0.005])
  blocker(scene, 'wayfinding', x, z, 0.23, 1.39, 0.22)
  scene.block('wayfinding', [x, 1.505, z], [1.15, 0.25, 0.14])
}

export function buildPlazaFurniture(scene: ExteriorSurfaces) {
  for (const side of [-1, 1]) {
    for (const x of [25, 46]) bench(scene, side * x, 72.2)
    for (const z of [59, 66, 73]) bollard(scene, side * 8.7, z)
    for (const z of [62, 70]) pathwayMarker(scene, side * 13.4, z, side)
    bin(scene, side * 17, 72.4)
    directory(scene, side * 12, 72.5)
    directionSign(scene, side * 9.2, 56.8, side)
  }
}
