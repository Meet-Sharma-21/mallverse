import {
  defaultPlayerCollisionDimensions, type PlayerCollisionBoundary, type PlayerCollisionDimensions,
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

/** Signed distance to the footprint, with its outward normal at the closest point. */
function footprintDistance(x: number, z: number, box: PlayerCollisionBoundary, normal: Horizontal) {
  const offsetX = x - Math.max(box.min[0], Math.min(x, box.max[0]))
  const offsetZ = z - Math.max(box.min[2], Math.min(z, box.max[2]))
  if (offsetX !== 0 || offsetZ !== 0) {
    const distance = Math.hypot(offsetX, offsetZ)
    normal.x = offsetX / distance
    normal.z = offsetZ / distance
    return distance
  }

  const left = x - box.min[0], right = box.max[0] - x
  const back = z - box.min[2], front = box.max[2] - z
  const distance = Math.min(left, right, back, front)
  normal.x = distance === left ? -1 : distance === right ? 1 : 0
  normal.z = normal.x !== 0 ? 0 : distance === back ? -1 : 1
  return -distance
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

/** Intersect a ray segment with the radius-expanded faces and circular corners. */
function sweptImpact(x: number, z: number, move: Horizontal, length: number, radius: number,
  boxes: readonly PlayerCollisionBoundary[], normal: Horizontal,
) {
  const ux = move.x / length, uz = move.z / length
  const lowX = Math.min(x, x + move.x) - radius, highX = Math.max(x, x + move.x) + radius
  const lowZ = Math.min(z, z + move.z) - radius, highZ = Math.max(z, z + move.z) + radius
  let earliest = Infinity

  for (const box of boxes) {
    const minX = box.min[0], maxX = box.max[0], minZ = box.min[2], maxZ = box.max[2]
    if (highX < minX || lowX > maxX || highZ < minZ || lowZ > maxZ) continue
    // Treat a start within rounding tolerance as contact, even when a very
    // shallow angle would put the calculated entry behind the ray origin.
    if (footprintDistance(x, z, box, normal) <= radius + tolerance &&
      move.x * normal.x + move.z * normal.z < -tolerance) return 0
    if (ux !== 0) {
      const distance = ((ux > 0 ? minX - radius : maxX + radius) - x) / ux
      const atZ = z + uz * distance
      if (distance >= -tolerance && atZ >= minZ && atZ <= maxZ) earliest = Math.min(earliest, distance)
    }
    if (uz !== 0) {
      const distance = ((uz > 0 ? minZ - radius : maxZ + radius) - z) / uz
      const atX = x + ux * distance
      if (distance >= -tolerance && atX >= minX && atX <= maxX) earliest = Math.min(earliest, distance)
    }
    // The four corner disks and the face strips form the rounded footprint.
    // Use distances along and across the ray to avoid subtracting large squares.
    for (let i = 0; i < 2; i++) {
      const fromX = x - (i === 0 ? minX : maxX)
      for (let j = 0; j < 2; j++) {
        const fromZ = z - (j === 0 ? minZ : maxZ)
        const across = fromX * uz - fromZ * ux
        const chord = radius * radius - across * across
        if (chord <= tolerance * tolerance) continue
        const distance = -(fromX * ux + fromZ * uz) - Math.sqrt(chord)
        if (distance >= -tolerance) earliest = Math.min(earliest, distance)
      }
    }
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
  // The closest feasible motion in 2D lies along a contact tangent or is zero.
  // Check every tangent against all contacts so simultaneous hits are order-independent.
  for (let i = 0; i < count; i += 2) {
    const tangentX = -normals[i + 1], tangentZ = normals[i]
    const along = move.x * tangentX + move.z * tangentZ
    const x = along * tangentX, z = along * tangentZ
    // The longest feasible orthogonal projection has the least error.
    // Comparing retained length preserves tiny slides on very long impacts.
    if (Math.abs(along) > retained && satisfiesContacts(x, z, normals, count, i)) {
      bestX = x
      bestZ = z
      retained = Math.abs(along)
    }
  }
  move.x = bestX
  move.z = bestZ
}

/** Create one resolver per player and static boundary set. Each call reuses the returned result. */
export function createPlayerCollisionResolver<Kind extends string>(boundaries: readonly PlayerCollisionBoundary<Kind>[],
  dimensions: PlayerCollisionDimensions = defaultPlayerCollisionDimensions,
) {
  const { radius, height } = dimensions
  if (!Number.isFinite(radius) || radius <= 0 || !Number.isFinite(height) || height <= 0) {
    throw new RangeError('Player collision dimensions must be finite and positive.')
  }
  const active: PlayerCollisionBoundary<Kind>[] = []
  const contactPool: Contact<Kind>[] = []
  const contacts: Contact<Kind>[] = []
  const normals = new Float64Array(boundaries.length * 2)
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
          if (boundary.min[1] < feet.y + height && boundary.max[1] > feet.y) active.push(boundary)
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
        // Keep the already validated recovery position if numerical error
        // invalidates the sweep, rather than returning a penetrating endpoint.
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
