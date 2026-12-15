import type { Point } from './surfaces'

export type SurfaceUV = readonly [u: number, v: number]

/** Site-space fallback for flat faces. Long curved strips pass their developed UVs. */
export function projectQuad(a: Point, b: Point, c: Point, d: Point): SurfaceUV[] {
  const x = b[0] - a[0], y = b[1] - a[1], z = b[2] - a[2]
  const dx = d[0] - a[0], dy = d[1] - a[1], dz = d[2] - a[2]
  const nx = Math.abs(y * dz - z * dy), ny = Math.abs(z * dx - x * dz), nz = Math.abs(x * dy - y * dx)
  return [a, b, c, d].map(([px, py, pz]) => {
    if (ny >= nx && ny >= nz) return [px, -pz]
    return nx > nz ? [pz, py] : [px, py]
  })
}
