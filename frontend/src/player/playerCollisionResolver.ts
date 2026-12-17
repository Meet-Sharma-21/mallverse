import {
  defaultPlayerCollisionDimensions, type PlayerBoxBoundary, type PlayerCircleBoundary,
  type PlayerCollisionBoundary, type PlayerCollisionDimensions, type PlayerObbBoundary,
} from './playerCollision.ts'

type Horizontal = { x: number; z: number }
type FeetPosition = Readonly<Horizontal & { y: number }>

type Contact<Kind extends string> = {
  boundary: PlayerCollisionBoundary<Kind>
  normalX: number
  normalZ: number
}

export type PlayerCollisionResult<Kind extends string = string> = Readonly<{
  /** Total X/Z displacement, including any initial overlap correction. */
  displacement: Readonly<Horizontal>
  recovery: Readonly<Horizontal>
  overlap: 'none' | 'recovered' | 'unresolved'
  contacts: readonly Readonly<Contact<Kind>>[]
  /** Some motion was discarded after reaching the iteration or precision limit. */
  limited: boolean
}>

const tolerance = 1e-7
const maxSlides = 8
const maxRecoverySteps = 8

function localBoxDistance(
  lx: number,
  lz: number,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  normal: Horizontal,
) {
  const offsetX = lx - Math.max(minX, Math.min(lx, maxX))
  const offsetZ = lz - Math.max(minZ, Math.min(lz, maxZ))
  if (offsetX !== 0 || offsetZ !== 0) {
    const distance = Math.hypot(offsetX, offsetZ)
    normal.x = offsetX / distance
    normal.z = offsetZ / distance
    return distance
  }

  const left = lx - minX, right = maxX - lx
  const back = lz - minZ, front = maxZ - lz
  const distance = Math.min(left, right, back, front)
  normal.x = distance === left ? -1 : distance === right ? 1 : 0
  normal.z = normal.x !== 0 ? 0 : distance === back ? -1 : 1
  return -distance
}

function circleDistance(x: number, z: number, circle: PlayerCircleBoundary, normal: Horizontal) {
  const dx = x - circle.center[0]
  const dz = z - circle.center[2]
  const dist = Math.hypot(dx, dz)
  if (dist > 1e-12) {
    normal.x = dx / dist
    normal.z = dz / dist
    return dist - circle.radius
  }
  normal.x = 0
  normal.z = 1
  return -circle.radius
}

function obbDistance(x: number, z: number, obb: PlayerObbBoundary, normal: Horizontal) {
  const cos = Math.cos(obb.yaw)
  const sin = Math.sin(obb.yaw)
  const dx = x - obb.center[0]
  const dz = z - obb.center[2]
  const lx = dx * cos - dz * sin
  const lz = dx * sin + dz * cos
  const [hx, hz] = obb.halfExtents
  const dist = localBoxDistance(lx, lz, -hx, hx, -hz, hz, normal)
  const lnx = normal.x
  const lnz = normal.z
  normal.x = lnx * cos + lnz * sin
  normal.z = -lnx * sin + lnz * cos
  return dist
}

/** Signed distance to the footprint, with its outward normal at the closest point. */
function footprintDistance(x: number, z: number, boundary: PlayerCollisionBoundary, normal: Horizontal) {
  if (boundary.shape === 'circle') return circleDistance(x, z, boundary, normal)
  if (boundary.shape === 'obb') return obbDistance(x, z, boundary, normal)
  return localBoxDistance(x, z, boundary.min[0], boundary.max[0], boundary.min[2], boundary.max[2], normal)
}

function verticalOverlap(boundary: PlayerCollisionBoundary, feetY: number, height: number) {
  const minY = boundary.shape === 'circle' || boundary.shape === 'obb' ? boundary.minY : boundary.min[1]
  const maxY = boundary.shape === 'circle' || boundary.shape === 'obb' ? boundary.maxY : boundary.max[1]
  return minY < feetY + height && maxY > feetY
}

function deepestOverlap(x: number, z: number, radius: number, boxes: readonly PlayerCollisionBoundary[],
  normal: Horizontal, deepestNormal: Horizontal,
) {
  let deepest = 0
  for (const box of boxes) {
    const depth = radius - footprintDistance(x, z, box, normal)
    if (depth <= deepest) continue
    deepest = depth
    deepestNormal.x = normal.x
    deepestNormal.z = normal.z
  }
  return deepest
}

function localBoxSweptImpact(
  lx: number,
  lz: number,
  lux: number,
  luz: number,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  radius: number,
  currentEarliest: number,
) {
  let earliest = currentEarliest
  if (lux !== 0) {
    const distance = ((lux > 0 ? minX - radius : maxX + radius) - lx) / lux
    const atZ = lz + luz * distance
    if (distance >= -tolerance && atZ >= minZ && atZ <= maxZ) earliest = Math.min(earliest, distance)
  }
  if (luz !== 0) {
    const distance = ((luz > 0 ? minZ - radius : maxZ + radius) - lz) / luz
    const atX = lx + lux * distance
    if (distance >= -tolerance && atX >= minX && atX <= maxX) earliest = Math.min(earliest, distance)
  }
  for (let i = 0; i < 2; i++) {
    const fromX = lx - (i === 0 ? minX : maxX)
    for (let j = 0; j < 2; j++) {
      const fromZ = lz - (j === 0 ? minZ : maxZ)
      const across = fromX * luz - fromZ * lux
      const chord = radius * radius - across * across
      if (chord <= tolerance * tolerance) continue
      const distance = -(fromX * lux + fromZ * luz) - Math.sqrt(chord)
      if (distance >= -tolerance) earliest = Math.min(earliest, distance)
    }
  }
  return earliest
}

/** Intersect a ray segment with expanded boxes, circles, and oriented boxes. */
function sweptImpact(x: number, z: number, move: Horizontal, length: number, radius: number,
  boundaries: readonly PlayerCollisionBoundary[], normal: Horizontal,
) {
  const ux = move.x / length, uz = move.z / length
  const lowX = Math.min(x, x + move.x) - radius, highX = Math.max(x, x + move.x) + radius
  const lowZ = Math.min(z, z + move.z) - radius, highZ = Math.max(z, z + move.z) + radius
  let earliest = Infinity

  for (const boundary of boundaries) {
    if (boundary.shape === 'circle') {
      const cx = boundary.center[0], cz = boundary.center[2], r = boundary.radius
      if (highX < cx - r || lowX > cx + r || highZ < cz - r || lowZ > cz + r) continue
      if (footprintDistance(x, z, boundary, normal) <= radius + tolerance &&
        move.x * normal.x + move.z * normal.z < -tolerance) return 0
      const expanded = r + radius
      const fromX = x - cx, fromZ = z - cz
      const across = fromX * uz - fromZ * ux
      const chord = expanded * expanded - across * across
      if (chord <= tolerance * tolerance) continue
      const distance = -(fromX * ux + fromZ * uz) - Math.sqrt(chord)
      if (distance >= -tolerance) earliest = Math.min(earliest, distance)
      continue
    }

    if (boundary.shape === 'obb') {
      const cos = Math.cos(boundary.yaw), sin = Math.sin(boundary.yaw)
      const [hx, hz] = boundary.halfExtents
      const spanX = Math.abs(cos) * hx + Math.abs(sin) * hz
      const spanZ = Math.abs(sin) * hx + Math.abs(cos) * hz
      const cx = boundary.center[0], cz = boundary.center[2]
      if (highX < cx - spanX || lowX > cx + spanX || highZ < cz - spanZ || lowZ > cz + spanZ) continue
      if (footprintDistance(x, z, boundary, normal) <= radius + tolerance &&
        move.x * normal.x + move.z * normal.z < -tolerance) return 0
      const dx = x - cx, dz = z - cz
      const lx = dx * cos - dz * sin, lz = dx * sin + dz * cos
      const lux = ux * cos - uz * sin, luz = ux * sin + uz * cos
      earliest = localBoxSweptImpact(lx, lz, lux, luz, -hx, hx, -hz, hz, radius, earliest)
      continue
    }

    const box = boundary as PlayerBoxBoundary
    const minX = box.min[0], maxX = box.max[0], minZ = box.min[2], maxZ = box.max[2]
    if (highX < minX || lowX > maxX || highZ < minZ || lowZ > maxZ) continue
    if (footprintDistance(x, z, box, normal) <= radius + tolerance &&
      move.x * normal.x + move.z * normal.z < -tolerance) return 0
    earliest = localBoxSweptImpact(x, z, ux, uz, minX, maxX, minZ, maxZ, radius, earliest)
  }
  return earliest <= length + tolerance ? Math.min(length, Math.max(0, earliest)) : Infinity
}

function satisfiesContacts(x: number, z: number, normals: Float64Array, count: number, skip = -1) {
  const slop = skip === -1 ? 0 : tolerance
  for (let i = 0; i < count; i += 2) {
    if (i !== skip && x * normals[i] + z * normals[i + 1] < -slop) return false
  }
  return true
}

function slide(move: Horizontal, normals: Float64Array, count: number) {
  if (satisfiesContacts(move.x, move.z, normals, count)) return
  let bestX = 0, bestZ = 0
  let retained = 0
  for (let i = 0; i < count; i += 2) {
    const tangentX = -normals[i + 1], tangentZ = normals[i]
    const along = move.x * tangentX + move.z * tangentZ
    const x = along * tangentX, z = along * tangentZ
    if (Math.abs(along) > retained && satisfiesContacts(x, z, normals, count, i)) {
      bestX = x
      bestZ = z
      retained = Math.abs(along)
    }
  }
  move.x = bestX
  move.z = bestZ
}

/** Create one resolver per player and boundary set. Supports live boundary updates without reset. */
export function createPlayerCollisionResolver<Kind extends string>(initialBoundaries: readonly PlayerCollisionBoundary<Kind>[],
  dimensions: PlayerCollisionDimensions = defaultPlayerCollisionDimensions,
) {
  const { radius, height } = dimensions
  if (!Number.isFinite(radius) || radius <= 0 || !Number.isFinite(height) || height <= 0) {
    throw new RangeError('Player collision dimensions must be finite and positive.')
  }
  let boundaries = initialBoundaries
  const active: PlayerCollisionBoundary<Kind>[] = []
  const contactPool: Contact<Kind>[] = []
  const contacts: Contact<Kind>[] = []
  let normals = new Float64Array(Math.max(16, boundaries.length * 2))
  const normal = { x: 0, z: 0 }
  const deepestNormal = { x: 0, z: 0 }
  const move = { x: 0, z: 0 }
  const displacement = { x: 0, z: 0 }
  const recovery = { x: 0, z: 0 }
  const result = { displacement, recovery, contacts, overlap: 'none' as PlayerCollisionResult['overlap'], limited: false }
  let lastFeetY = NaN

  function rememberContact(boundary: PlayerCollisionBoundary<Kind>) {
    for (const contact of contacts) {
      if (contact.boundary === boundary && Math.abs(contact.normalX - normal.x) < tolerance &&
        Math.abs(contact.normalZ - normal.z) < tolerance) return
    }
    const slot = contacts.length
    const contact = contactPool[slot] ??= { boundary, normalX: normal.x, normalZ: normal.z }
    contact.boundary = boundary
    contact.normalX = normal.x
    contact.normalZ = normal.z
    contacts.push(contact)
  }

  return {
    setBoundaries(nextBoundaries: readonly PlayerCollisionBoundary<Kind>[]) {
      boundaries = nextBoundaries
      if (nextBoundaries.length * 2 > normals.length) {
        normals = new Float64Array(nextBoundaries.length * 2)
      }
      lastFeetY = NaN
    },
    resolve(feet: FeetPosition, requested: Readonly<Horizontal>): PlayerCollisionResult<Kind> {
      let x = feet.x, z = feet.z
      move.x = requested.x
      move.z = requested.z
      if (!Number.isFinite(x + move.x) || !Number.isFinite(z + move.z) ||
        !Number.isFinite(feet.y) || !Number.isFinite(Math.hypot(move.x, move.z))) {
        throw new RangeError('Player position and requested displacement must be finite.')
      }

      contacts.length = 0
      displacement.x = displacement.z = recovery.x = recovery.z = 0
      result.overlap = 'none'
      result.limited = false
      if (feet.y !== lastFeetY) {
        lastFeetY = feet.y
        active.length = 0
        for (const boundary of boundaries) {
          if (verticalOverlap(boundary, feet.y, height)) active.push(boundary)
        }
      }

      let recoveryBudget = radius * 0.5
      for (let pass = 0; pass <= maxRecoverySteps; pass++) {
        const depth = deepestOverlap(x, z, radius, active, normal, deepestNormal)
        if (depth <= tolerance) break
        const step = depth + tolerance
        if (step > recoveryBudget || pass === maxRecoverySteps) {
          result.overlap = 'unresolved'
          return result
        }
        x += deepestNormal.x * step
        z += deepestNormal.z * step
        recoveryBudget -= step
      }
      recovery.x = x - feet.x
      recovery.z = z - feet.z
      if (recovery.x !== 0 || recovery.z !== 0) result.overlap = 'recovered'

      for (let pass = 0; pass < maxSlides; pass++) {
        const length = Math.hypot(move.x, move.z)
        if (length === 0) break
        const impact = sweptImpact(x, z, move, length, radius, active, normal)
        if (!Number.isFinite(impact)) {
          x += move.x
          z += move.z
          move.x = move.z = 0
          break
        }
        const fraction = impact / length
        x += move.x * fraction
        z += move.z * fraction
        let count = 0
        for (const box of active) {
          if (footprintDistance(x, z, box, normal) > radius + tolerance) continue
          rememberContact(box)
          normals[count++] = normal.x
          normals[count++] = normal.z
        }
        move.x *= 1 - fraction
        move.z *= 1 - fraction
        slide(move, normals, count)
      }

      result.limited = move.x !== 0 || move.z !== 0
      if (deepestOverlap(x, z, radius, active, normal, deepestNormal) > tolerance) {
        result.limited = true
        displacement.x = recovery.x
        displacement.z = recovery.z
      } else {
        displacement.x = x - feet.x
        displacement.z = z - feet.z
      }
      return result
    },
  }
}
