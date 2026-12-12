import { MathUtils, Vector3 } from 'three'

type SegmentCheck = (from: Vector3, to: Vector3) => boolean

export function clearCameraPath(points: Vector3[], clear: SegmentCheck) {
  return points.slice(1).every((point, index) => clear(points[index], point))
}

// Try a direct route, then pass above the counters. The forward extensions let
// the camera descend outside the shelf before approaching a recessed display.
export function planCameraPath(overview: Vector3, close: Vector3, target: Vector3, clear: SegmentCheck) {
  if (clear(overview, close)) return [overview, close]
  const forward = close.clone().sub(target).setY(0).normalize()
  for (const height of [2.05, 2.45, 2.85, 3.25]) {
    const raisedStart = overview.clone().setY(Math.max(overview.y, height))
    for (const extension of [0, 0.55, 1.05, 1.65]) {
      const approach = close.clone().addScaledVector(forward, extension)
      const raisedEnd = approach.clone().setY(Math.max(approach.y, height))
      const route = [overview, raisedStart, raisedEnd, approach, close]
        .filter((point, index, all) => index === 0 || point.distanceToSquared(all[index - 1]) > 1e-10)
      if (clearCameraPath(route, clear)) return route
    }
  }
  return null
}

export function cameraTravel(route: Vector3[]) {
  const points = route.filter((point, index) => index === 0 || point.distanceToSquared(route[index - 1]) > 1e-10)
  const distances = [0]
  for (let index = 1; index < points.length; index++) {
    distances.push(distances[index - 1] + points[index].distanceTo(points[index - 1]))
  }
  const length = distances[distances.length - 1]
  return {
    points,
    duration: MathUtils.clamp(1.15 + length * 0.07, 1.2, 1.8),
    sample(position: Vector3, progress: number) {
      const distance = length * progress
      const next = distances.findIndex((end, index) => index > 0 && end >= distance)
      if (next < 1 || length < 1e-8) {
        position.copy(points[points.length - 1])
        return Math.max(0, points.length - 2)
      }
      const t = (distance - distances[next - 1]) / (distances[next] - distances[next - 1])
      // Ease through each validated straight segment, including at route corners.
      position.lerpVectors(points[next - 1], points[next], t * t * (3 - 2 * t))
      return next - 1
    },
  }
}
