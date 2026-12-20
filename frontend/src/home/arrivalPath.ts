import { exteriorLayout } from '../world/exterior/layout.ts'

const { entrance, canopy } = exteriorLayout
export const entranceZ = entrance.outerZ + entrance.railOffset
export const laneX = (entrance.x[1] + entrance.dividerWidth / 2) / 2
export const collectionStart = 5.12
export const collectionEnd = 6
export const invitationStart = 6.48
export const storyLength = 7
const approachSpeed = 6

export function chapterAt(progress: number) {
  if (progress < 0.34) return 'arrival'
  if (progress < 1.5) return 'architecture'
  if (progress < 4.55) return 'passage'
  if (progress < collectionStart) return 'atrium'
  return progress < invitationStart ? 'collection' : 'invitation'
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t
function ease(value: number, start: number, end: number) {
  const x = Math.max(0, Math.min(1, (value - start) / (end - start)))
  return x * x * x * (x * (6 * x - 15) + 10)
}

// Release the product plates before the closing lines appear. The camera
// still has half a beat to drift into the final composition.
export function collectionExit(progress: number) {
  return ease(progress, collectionEnd, invitationStart)
}

// A native scroll jump can span the whole building. Bound camera travel even
// on the first frame after an idle period or a slow asset decode.
export function advanceTravel(current: number, target: number, delta: number) {
  const dt = Math.min(1 / 30, Math.max(0, delta))
  const step = 2 * dt
  const change = (target - current) * (1 - Math.exp(-16 * dt))
  const next = current + Math.max(-step, Math.min(step, change))
  return Math.abs(next - target) < 0.0001 ? target : next
}

// Progress, Z in metres, and signed metres per scroll unit. Shared Hermite
// tangents maintain unimodal speed curves, a poised glide under the canopy,
// and a sweeping deceleration into the Grand Atrium reveal.
const approach = [
  [1, canopy.z[1] + 17.5, -approachSpeed],
  [1.65, 60.8, -22.5],
  [2.12, 51.8, -13.5],
  [2.72, 46.8, -6.2],
  [3, entranceZ, -5.9],
  [3.35, 43, -7.1],
  [3.65, entrance.innerZ, -13.5],
  [4.12, 29, -27.5],
  [4.53, 19, -17.5],
  [5, 15, -1.9],
  [collectionEnd, 13.45, 0],
] as const

function depth(progress: number, wide: boolean) {
  for (let i = 1; i < approach.length; i++) {
    const [end, z1, v1] = approach[i]
    if (progress > end) continue
    const [start, z0, v0] = approach[i - 1]
    const span = end - start
    const t = (progress - start) / span
    const from = !wide && i === 1 ? canopy.z[1] + 19 : z0
    return lerp(from, z1, t * t * (3 - 2 * t)) + span * t * (1 - t) * ((1 - t) * v0 - t * v1)
  }
  return approach[approach.length - 1][1]
}

export function sampleArrival(progress: number, aspect: number, intro: number) {
  const wide = aspect > 1
  const endX = wide ? 7 : 4.8
  const endZ = canopy.z[1] + (wide ? 17.5 : 19)
  const approachSlope = endX / (endZ - canopy.z[1])
  const endAnchor = wide ? 0.69 : 0.5
  const endShift = wide ? -0.31 : -0.033
  const initialFov = wide ? 46 : 60
  if (progress <= 1) {
    const t = ease(progress, 0, 1)
    const remaining = (1 - intro) ** 2
    // Keep the signed forward speed of the first Hermite segment as the
    // camera finishes its lateral sweep. The canopy remains the look target.
    const lead = approachSpeed * progress ** 3 * (1 - progress)
    const x = lerp(wide ? 32 + 5 * remaining : 17 + 3 * remaining, endX, t * (1.6 - 0.6 * t)) + lead * approachSlope
    const z = lerp(wide ? 83 + 4 * remaining : 94 + 3 * remaining, endZ, t * (0.3 + 0.7 * t)) + lead
    const anchor = wide ? Math.max(0.65, Math.min(0.735, 0.48 + 0.36 / aspect)) : 0.46
    return {
      x, y: lerp(4.25 + 1.25 * remaining, 1.8, t), z,
      yaw: Math.atan2(x, z - canopy.z[1]), pitch: 0, fov: initialFov,
      anchor: lerp(anchor, endAnchor, t), shift: lerp(wide ? -0.225 : -0.018, endShift, t), doors: 0,
    }
  }

  const align = ease(progress, 1, 2.12)
  // Lift the gaze past the fountain first, then arc around it. The arc is
  // halfway through at the approved atrium shot (7.7, 2.4, 15).
  const reveal = ease(progress, 4, 5)
  const arc = ease(progress, 4, collectionEnd)
  const collection = ease(progress, 5, collectionEnd)
  // Carry the same lateral tangent out of the canopy shot until lane alignment takes over.
  const approachX = endX - (progress - 1) * approachSpeed * approachSlope
  const galleryX = lerp(approachX, laneX, align) + (7.7 - laneX - 1.6) * reveal + 3.2 * arc
  const galleryZ = depth(progress, wide)
  // Crane up along the clear inside edge of the courtyard, keeping the
  // fountain and chandelier on a shared axis as the balconies sweep past.
  const finale = ease(progress, collectionEnd, storyLength)
  const yaw = Math.atan2(galleryX, galleryZ) + 0.58 * finale
  const radius = Math.hypot(galleryX, galleryZ) - 0.55 * finale
  const x = finale ? Math.sin(yaw) * radius : galleryX
  const z = finale ? Math.cos(yaw) * radius : galleryZ
  const y = lerp(1.8, 1.7, align) + 0.55 * reveal + 0.3 * arc + 2.7 * finale
  const tilt = ease(progress, 3.8, 4.87)
  const atriumLens = lerp(initialFov, wide ? 62 : 74, align)
  return {
    x, y, z,
    yaw: Math.atan(approachSlope) * (1 - align) + yaw * ease(progress, 3.45, 4.65),
    pitch: Math.atan2(9 - y, radius) * tilt,
    fov: lerp(atriumLens, wide ? 78 : 103, ease(progress, 3.92, 4.96)) - (wide ? 3 : 1.5) * collection +
      (wide ? 3.5 : -3) * finale,
    // Leave the chandelier in the gap between the editorial and the plates.
    anchor: lerp(endAnchor, 0.5, align) + (endAnchor - 0.5) * reveal +
      (wide ? 0.31 * finale - 0.3 * collection : 0),
    shift: lerp(endShift, 0, align) + (wide ? -0.032 : 0.141) * reveal + (wide ? 0.032 : 0.045) * finale,
    doors: 1 - ease(Math.abs(z - entranceZ), 1.75, 6.2),
  }
}
