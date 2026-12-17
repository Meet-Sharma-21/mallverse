import { exteriorLayout, exteriorOutline, type PlanPoint } from './layout'
import { textureProfile, type Finish } from './materials'
import type { SurfaceUV } from './surfaceUV'
import type { ExteriorSolid } from './exteriorBoundaries'
import { ExteriorSurfaces, type Point } from './surfaces'

/** The glass line stays inside the planning envelope. The ribbon edges return to the glazing. */
export function buildFacade(scene: ExteriorSurfaces, connectedPortal = false) {
  const { building, entrance, skylight } = exteriorLayout
  const outline = exteriorOutline()
  const arcLength = [0]
  for (const [i, [x, z]] of outline.entries()) {
    const [nx, nz] = outline[(i + 1) % outline.length]
    arcLength.push(arcLength[i] + Math.hypot(nx - x, nz - z))
  }
  const perimeter = arcLength[outline.length]
  function ringPoint(i: number, y: number, inset: number): Point {
    const [x, z] = outline[i]
    // Scale about the atrium for a continuous offset around the radiused corners.
    return [x * (1 - inset / building.x[1]), y, z * (1 - inset / building.z[1])]
  }
  const pierCentre = (t: number) => 8.1 + 6.8 * Math.sin(Math.PI * t) - 1.8 * t
  for (let i = 0; i < outline.length; i++) {
    const j = (i + 1) % outline.length
    const [x, z] = outline[i]
    const portal = x === entrance.x[0] && outline[j][0] === entrance.x[1] && z === entrance.outerZ
    const floor = portal ? entrance.height : 0
    const south = z > building.z[1] - 4
    const glassInset = 0.82
    const strip = (finish: Finish, a: number, b: number, c: number, d: number, inner: number, outer: number,
      hallHalfWidth = 0, solid?: ExteriorSolid) => {
      const bottomA = ringPoint(i, a, inner), bottomB = ringPoint(j, b, inner)
      const topA = ringPoint(i, d, outer), topB = ringPoint(j, c, outer)
      const repeat = textureProfile(finish)?.repeat ?? 1
      // Fit an integer number of repeats around the closed shell so the
      // final bay meets the first without a texture phase jump.
      const metreScale = Math.round(perimeter / repeat) * repeat / perimeter
      const coordinates = (start: number, end: number): SurfaceUV[] => {
        const u = (t: number) => (arcLength[i] + (arcLength[i + 1] - arcLength[i]) * t) * metreScale
        return [[u(start), a + (b - a) * start - inner], [u(end), a + (b - a) * end - inner],
          [u(end), d + (c - d) * end - outer], [u(start), d + (c - d) * start - outer]]
      }
      if (hallHalfWidth > 0 && south) {
        const side = Math.sign(x + outline[j][0])
        const start = side * x, end = side * outline[j][0]
        if (Math.max(start, end) <= hallHalfWidth) return
        if (Math.min(start, end) < hallHalfWidth) {
          const t = (hallHalfWidth - start) / (end - start)
          const lerp = (p: Point, q: Point): Point => [
            p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t,
          ]
          const low = lerp(bottomA, bottomB), high = lerp(topA, topB)
          if (start < end) scene.quad(finish, low, bottomB, topB, high, solid, coordinates(t, 1))
          else scene.quad(finish, bottomA, low, high, topA, solid, coordinates(0, t))
          return
        }
      }
      scene.quad(finish, bottomA, bottomB, topB, topA, solid, coordinates(0, 1))
    }
    for (const [level, elevation] of building.levels.entries()) {
      const bottom = Math.max(elevation, floor), top = building.levels[level + 1] ?? building.roof
      // Slightly raked panes catch different bands of the sky. Solid spandrels close the step at slab level.
      const rake = (u: number) => south && !portal ? 0.10 + 0.22 * Math.exp(-((u / 36) ** 2)) : 0.12
      const bottomInset = glassInset + 0.15
      const point = (n: number) => ringPoint(n, top, glassInset - rake(outline[n][0]))
      scene.quad('glazing', ringPoint(i, bottom, bottomInset), ringPoint(j, bottom, bottomInset), point(j), point(i), level === 0 ? 'facade' : undefined)
      scene.quad('frame', point(i), point(j), ringPoint(j, top, bottomInset), ringPoint(i, top, bottomInset))
      const mullionBottom = z === entrance.outerZ && Math.abs(x) <= entrance.x[1] ? Math.max(bottom, entrance.height) : bottom
      const cap = point(i)
      scene.beam('frame', ringPoint(i, mullionBottom, bottomInset - 0.04),
        ringPoint(i, top, glassInset - rake(x) - 0.04), 0.115, 0.115, level === 0 ? 'facade' : undefined)
      if (south && Math.abs(x) < 16) {
        scene.beam('bronze', ringPoint(i, mullionBottom, bottomInset - 0.08), [cap[0], cap[1], cap[2] + 0.08], 0.085, 0.085, level === 0 ? 'facade' : undefined)
      }
    }
    strip('limestone', floor, floor, floor + 0.32, floor + 0.32, 0.1, 0.1, 0, 'facade')
    strip('bronze', floor + 0.32, floor + 0.32, floor + 0.32, floor + 0.32, 0.1, glassInset, 0, 'facade')
    for (const [index, datum] of building.levels.entries()) {
      if (index === 0) continue
      // Each successive ribbon crests further from the portal. Straight flanks return to the slab datums.
      const sweep = ([px, pz]: PlanPoint) => {
        const southWeight = Math.max(0, Math.min(1, (pz - 12) / 27))
        const distance = (Math.abs(px) - (10 + index * 9)) / 13
        return southWeight * (2.8 * Math.exp(-distance * distance) - 1.5 * Math.exp(-((px / 15) ** 2)))
      }
      const a = datum + sweep(outline[i]), b = datum + sweep(outline[j])
      // The ribbons terminate at the tall central glass hall.
      const hall = pierCentre((a + b) / (2 * building.roof))
      const depth = 0.06 + 0.07 * (index % 2)
      strip('copper', a - 0.6, b - 0.6, b - 0.44, a - 0.44, glassInset, depth, hall, 'facade')
      strip('bronze', a - 0.44, b - 0.44, b - 0.28, a - 0.28, depth, 0, hall)
      strip('limestone', a - 0.28, b - 0.28, b + 0.53, a + 0.53, 0, depth, hall)
      strip('roof', a + 0.53, b + 0.53, b + 0.59, a + 0.59, depth, glassInset, hall)
    }
    // The underside of the crown widens above the entrance and around the building shoulders.
    const soffit = ([px, pz]: PlanPoint) => building.roof - 0.55 -
      (pz > 0 ? 1.55 * Math.cos(px / 17) ** 2 * Math.min(1, pz / 35) : 0)
    const a = soffit(outline[i]), b = soffit(outline[j])
    strip('copper', a, b, b + 0.27, a + 0.27, glassInset, 0)
    strip('bronze', a + 0.27, b + 0.27, b + 0.46, a + 0.46, 0, 0)
    strip('limestone', a + 0.46, b + 0.46, building.parapet, building.parapet, 0, 0.34)
    strip('limestone', building.parapet, building.parapet, building.parapet, building.parapet, 0.34, 0.65)
    strip('roof', building.parapet, building.parapet, building.roof, building.roof, 0.65, 0.65)
    if (connectedPortal) {
      // Leave the central 1.16x elliptical skylight vault open so daylight illuminates the Grand Atrium.
      const roofA = ringPoint(i, building.roof, 0.65)
      const roofB = ringPoint(j, building.roof, 0.65)
      const holeRx = skylight.x[1] * 1.16, holeRz = skylight.z[1] * 1.16
      const clampHole = ([hx, , hz]: Point): Point => {
        const d = Math.hypot(hx / holeRx, hz / holeRz) || 1
        return [hx / d, building.roof, hz / d]
      }
      scene.quad('roof', roofA, roofB, clampHole(roofB), clampHole(roofA))
    } else {
      scene.quad('roof', ringPoint(i, building.roof, 0.65), ringPoint(j, building.roof, 0.65),
        [0, building.roof, 0], [0, building.roof, 0])
    }
    // Bronze brise-soleil at the ends of the gallery. The central glazed bay remains clear.
    if (Math.abs(x) > 42 && z > -20) {
      for (const fraction of [0.25, 0.75]) {
        const p = ringPoint(i, 0, 0.46), q = ringPoint(j, 0, 0.46)
        const cx = p[0] + (q[0] - p[0]) * fraction, cz = p[2] + (q[2] - p[2]) * fraction
        scene.box('bronze', [cx, building.roof / 2, cz], [0.13, building.roof - 0.7, 0.5],
          -Math.atan2(q[2] - p[2], q[0] - p[0]) + 0.3, 'facade')
      }
    }
  }

  // Two tapered stone piers frame the multi-storey entrance hall. Their stepped
  // bronze reveals and sill returns expose the depth of the curtain wall.
  for (const side of [-1, 1]) {
    const cheek = (t: number, edge: number, depth: number): Point => {
      const centre = pierCentre(t)
      const halfWidth = 0.50 + 0.9 * Math.sin(Math.PI * t) ** 2 + 0.5 * t
      return [side * (centre + edge * halfWidth), t * building.roof, entrance.outerZ - depth]
    }
    for (let i = 0; i < 32; i++) {
      const a = i / 32, b = (i + 1) / 32
      scene.quad('limestone', cheek(a, -1, 0), cheek(a, 1, 0), cheek(b, 1, 0), cheek(b, -1, 0), 'pier')
      scene.quad('bronze', cheek(a, -1, 0), cheek(b, -1, 0), cheek(b, -1, 0.56), cheek(a, -1, 0.56), 'pier')
      scene.quad('copper', cheek(a, 1, 0), cheek(b, 1, 0), cheek(b, 1, 0.62), cheek(a, 1, 0.62), 'pier')
    }
  }

  // Two folded crescent roofs gather around the lantern. Open slots between the
  // raised eaves and the roof deck read as clerestories from oblique viewpoints.
  for (const side of [-1, 1]) {
    const leaf = (t: number, u: number): Point => {
      const taper = Math.sin(Math.PI * t)
      const x = Math.cos(t * Math.PI) * (building.x[1] - 4)
      const inner = 2 + 16.5 * taper
      const outer = 2 + 36 * taper
      const ridge = (1 - Math.abs(2 * u - 1)) * 0.48
      return [x, building.roof + 0.06 + taper * (0.42 + ridge), side * (inner + (outer - inner) * u)]
    }
    for (let i = 0; i < 48; i++) {
      const a = i / 48, b = (i + 1) / 48
      for (const u of [0, 0.5]) {
        scene.quad(u === 0 ? 'limestone' : 'roof', leaf(a, u), leaf(b, u), leaf(b, u + 0.5), leaf(a, u + 0.5))
      }
      for (const u of [0, 1]) {
        const p = leaf(a, u), q = leaf(b, u)
        scene.quad('bronze', p, q, [q[0], building.roof, q[2]], [p[0], building.roof, p[2]])
      }
      if (i % 2 === 0 && i > 0) {
        for (const u of [0, 0.5]) scene.quad('inlay', leaf(a, u), leaf(a, u + 0.5),
          leaf(a + 0.0011, u + 0.5), leaf(a + 0.0011, u))
      }
    }
  }

  // Oval lantern with a raised kerb, standing seams and two concentric glazing rails.
  const radial = (angle: number, r: number, y: number): Point =>
    [Math.cos(angle) * skylight.x[1] * r, y, Math.sin(angle) * skylight.z[1] * r]
  const lift = (r: number) => skylight.crest - (skylight.crest - skylight.eave) * r * r
  const count = 48
  for (let i = 0; i < count; i++) {
    const a = i / count * Math.PI * 2, b = (i + 1) / count * Math.PI * 2
    const kerb = (finish: Finish, r: number, y: number, s: number, h: number) =>
      scene.quad(finish, radial(a, r, y), radial(a, s, h), radial(b, s, h), radial(b, r, y))
    // The connected atrium owns the complete lantern and its curb.
    if (!connectedPortal) {
      kerb('limestone', 1.16, building.roof, 1.14, skylight.eave)
      kerb('bronze', 1.14, skylight.eave, 1, skylight.eave)
      for (let k = 0; k < 8; k++) {
        const r = k / 8, s = (k + 1) / 8
        kerb('glazing', r, lift(r), s, lift(s))
        if (i % 2 === 0) {
          scene.quad('bronze', radial(a, r, Math.min(skylight.crest, lift(r) + 0.015)), radial(a, s, lift(s) + 0.015),
            radial(a + 0.014, s, lift(s) + 0.015), radial(a + 0.014, r, Math.min(skylight.crest, lift(r) + 0.015)))
        }
        if (k === 3 || k === 6) kerb('frame', r, lift(r) + 0.012, r + 0.012, lift(r + 0.012) + 0.012)
      }
    }
  }
}
