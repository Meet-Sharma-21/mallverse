import { createPlayerLook, eyeHeight, firstPersonFov, orbitHeight, thirdPersonFov } from '../player/playerCamera.ts'
import { exteriorLayout } from '../world/exterior/layout.ts'

const { entrance, canopy } = exteriorLayout
export const entranceZ = entrance.outerZ + entrance.railOffset
export const laneX = (entrance.x[1] + entrance.dividerWidth / 2) / 2
export const overlook = 5
export const storyLength = 6
// The south-east promenade faces the fountain, clear of the seating ring.
export const atriumSpawn = { position: [5.9, 0, 11.25], yaw: -Math.PI + 0.36 } as const
export const arrivalLook = { ...createPlayerLook(atriumSpawn.yaw).read(), pitch: -0.14 }
const approachSpeed = 6

export function chapterAt(progress: number) {
  if (progress < 0.34) return 'arrival'
  if (progress < 1.5) return 'architecture'
  if (progress < 4.55) return 'passage'
  return 'atrium'
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t
function ease(value: number, start: number, end: number) {
  const x = Math.max(0, Math.min(1, (value - start) / (end - start)))
  return x * x * x * (x * (6 * x - 15) + 10)
}

// The title follows the rendered camera, including on the way back out.
// Leave the glass doors and the final character framing free of type.
export function atriumPresentation(progress: number) {
  return {
    light: ease(progress, 3.88, 4.66) * (1 - ease(progress, 5.08, 5.78)),
    drift: ease(progress, 3.85, 5.78),
  }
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
  [overlook, 15, 0],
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

export function sampleArrival(progress: number, aspect: number, intro: number, firstPerson = false) {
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
  // Lift above the promenade to frame the skylight. The player starts
  // below this frame, then comes into view as the camera settles behind them.
  const reveal = ease(progress, 4, overlook)
  // Start on the inner side of the promenade, then arc out and up as
  // the fountain and galleries separate in depth. Zero at both joins.
  const arc = 4 * reveal * (1 - reveal)
  const approachX = endX - (progress - 1) * approachSpeed * approachSlope
  const x = lerp(approachX, laneX, align) + (7.7 - laneX) * reveal - 0.54 * arc
  const z = depth(progress, wide)
  const y = lerp(1.8, 1.7, align) + 3.1 * reveal + 0.42 * arc
  const tilt = ease(progress, 3.8, 4.87)
  const yaw = Math.atan(approachSlope) * (1 - align) + Math.atan2(x, z) * ease(progress, 3.45, 4.65)
  const pitch = Math.atan2(11 - y, Math.hypot(x, z)) * tilt + 0.035 * arc
  const atriumLens = lerp(initialFov, wide ? 62 : 74, align)
  const fov = lerp(atriumLens, wide ? 76 : 86, ease(progress, 3.92, 4.96)) - 2 * arc
  const settle = ease(progress, overlook, storyLength)
  const shoulder = settle * (1 - settle)
  const [px, , pz] = atriumSpawn.position
  const distance = firstPerson ? 0 : arrivalLook.orbitDistance
  const back = distance * Math.cos(arrivalLook.pitch)
  return {
    x: lerp(x, px - back * Math.sin(arrivalLook.yaw), settle) + 0.48 * shoulder,
    y: lerp(y, firstPerson ? eyeHeight : orbitHeight - distance * Math.sin(arrivalLook.pitch), settle),
    z: lerp(z, pz - back * Math.cos(arrivalLook.yaw), settle),
    yaw: lerp(yaw, Math.PI + arrivalLook.yaw, settle) + 0.11 * shoulder,
    pitch: lerp(pitch, arrivalLook.pitch, settle),
    fov: lerp(fov, firstPerson ? firstPersonFov : thirdPersonFov, settle),
    anchor: lerp(endAnchor, 0.5, align),
    shift: lerp(endShift, 0, align),
    doors: 1 - ease(Math.abs(z - entranceZ), 1.75, 6.2),
  }
}

// Native scroll expresses intent. Only the rendered camera can hand off.
// Before crossing the plaza we need the room. Before tilting down we need
// the rig (or a confirmed character failure and first-person fallback).
export function arrivalTarget(requested: number, plaza: boolean, atrium: boolean, character: boolean) {
  return Math.min(requested, !plaza ? 0 : !atrium ? 1 : !character ? overlook : storyLength)
}

export function canEnter(requested: number, rendered: number, target: number) {
  return requested === storyLength && target === storyLength && rendered === storyLength
}
