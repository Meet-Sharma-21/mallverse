import { showroomGeometry } from './geometry'
import { shelfLights, type Footprint } from './staticLighting'
import { islands, islandTop, layout, storefrontApronDepth, wallBay, wallShelf } from './layout'
import { addDisplayFixtures } from './displayFixtures'
import { addRetailSignage } from './signage'
import { buildNexTechPlayerBoundaries, type PlayerSolidKind } from './playerBoundaries'
import type { SurfaceImages } from './surfaceMaps'

export function buildShowroom(images: SurfaceImages, anisotropy: number, connected = false) {
  const geometry = showroomGeometry(images, anisotropy)
  const { zone, box, slab, brand, assemble, dispose, playerSolids } = geometry
  const { width, depth, height, entrance } = layout
  const side = width / 2, front = depth / 2, rear = -front
  box('shadow', 0, -0.14, 0, width, 0.20, depth)
  const feet: Footprint[] = []
  function plinth(finish: 'obsidian' | 'shadow', foot: Footprint, kind: PlayerSolidKind) {
    feet.push(foot)
    slab([finish, kind], foot.x, 0.075, foot.z, foot.width, 0.15, foot.depth, foot.radius)
  }
  const columns = 8, rows = 10
  const tileW = width / columns, tileD = depth / rows
  for (let col = 0; col < columns; col++) {
    for (let row = 0; row < rows; row++) {
      box('stone', -side + (col + 0.5) * tileW, -0.024, rear + (row + 0.5) * tileD,
        tileW - 0.009, 0.048, tileD - 0.009)
    }
  }
  box('obsidian', 0, height + 0.10, 0, width, 0.20, depth)
  box(['wall', 'wall'], 0, height / 2, rear - 0.10, width, height, 0.20)
  for (const sign of [-1, 1]) {
    box(['shadow', 'wall'], sign * (side + 0.10), height / 2, 0, 0.20, height, depth)
    box('champagne', sign * (entrance / 2 + 0.12), 0.005, 0, 0.016, 0.01, depth)
    // Three recessed merchandising bays, each with floating shelves and a lit reveal.
    for (let bay = 0; bay < 3; bay++) {
      const z = (bay - 1) * wallBay.spacing
      const bayDepth = wallBay.depth
      box(['wall', 'wall'], sign * (side - 0.08), height / 2, z, 0.16, height - 0.12, bayDepth)
      box('champagne', sign * (side - 0.18), 2.04, z, 0.09, 2.48, bayDepth * 0.77)
      box(['bayBacking', 'shelving'], sign * (side - 0.24), shelfLights.backingY, z,
        0.12, shelfLights.backingHeight, bayDepth * 0.763)
      for (const level of shelfLights.levels) {
        // Extra headroom above the television and its integrated stand.
        const y = level + (sign === 1 && bay === 0 && level === shelfLights.levels[1] ? 0.24 : 0)
        box(['titanium', 'shelving'], sign * wallShelf.x, y, z, wallShelf.width, wallShelf.thickness, bayDepth * 0.69)
        box('warm', sign * (side - 0.68), y - shelfLights.underShelf, z, 0.15, 0.014, bayDepth * 0.67)
      }
      box('diffuser', sign * (side - 0.32), shelfLights.headerY, z, 0.08, 0.042, bayDepth * 0.69)
    }
    // Three glass lites flank each side of the open entry portal.
    const lite = (side - entrance / 2) / 3
    for (let i = 0; i < 3; i++) {
      box(['glass', 'glass'], sign * (entrance / 2 + (i + 0.5) * lite), height / 2, front,
        lite - 0.04, height - 0.08, 0.024)
      box(['titanium', 'pillar'], sign * (entrance / 2 + (i + 1) * lite), height / 2, front, 0.048, height, 0.095)
    }
    // Flush glass markings make the clear panes readable at eye level.
    for (const y of [0.98, 1.04]) {
      box('titanium', sign * (side + entrance / 2) / 2, y, front - 0.018,
        side - entrance / 2, 0.014, 0.008)
    }
    box(['champagne', 'pillar'], sign * entrance / 2, height / 2, front, 0.14, height, 0.34)
    box('warm', sign * (entrance / 2 - 0.075), height / 2, front, 0.012, height, 0.12)
    box(['titanium', 'wall'], sign * (side + entrance / 2) / 2, 0.065, front,
      side - entrance / 2, 0.13, 0.12)
  }
  box('titanium', 0, height - 0.09, front, width, 0.18, 0.18)
  box('obsidian', 0, height - 0.38, front, entrance, 0.76, 0.34)
  if (!connected) box('stone', 0, -0.06, front + storefrontApronDepth / 2, width, 0.1, storefrontApronDepth)

  // Rear wall: floating brand panel framed by graduated metal fins.
  box(['obsidian', 'wall'], 0, height / 2, rear + 0.12, width - 0.6, height - 0.38, 0.24)
  for (const sign of [-1, 1]) {
    for (let i = 0; i < 35; i++) {
      const x = side * (0.35 + i * 0.017)
      const rise = 1.95 + 1.65 * Math.sin(i / 34 * Math.PI * 0.9)
      box(i % 4 === 0 ? 'champagne' : 'titanium', sign * x, height / 2, rear + 0.32,
        0.047, rise, 0.17)
    }
  }
  box('champagne', 0, height * 0.58, rear + 0.31, width * 0.34, 1.51, 0.11)
  box('obsidian', 0, height * 0.58, rear + 0.38, width * 0.338, 1.48, 0.10)
  brand(0, height * 0.58, rear + 0.44, 6.6, 1.24)
  brand(0, height - 0.38, front - 0.18, 3.2, 0.6, Math.PI)
  brand(0, height - 0.38, front + 0.18, 3.2, 0.6)

  // Cantilevered pearl counters, champagne edges, and recessed fluted bases.
  function counter(x: number, z: number, w: number, d: number, top: number) {
    plinth('obsidian', { x, z, width: w - 0.35, depth: d - 0.32, radius: 0.24 }, 'counter')
    slab(['titanium', 'counter'], x, top / 2, z, w - 0.5, top - 0.18, d - 0.48, 0.23)
    for (const face of [-1, 1]) {
      for (let rib = -w / 2 + 0.55; rib <= w / 2 - 0.55; rib += 0.10) {
        box('obsidian', x + rib, top / 2, z + face * (d - 0.48) / 2,
          0.032, top - 0.24, 0.035)
      }
    }
    slab('warm', x, top - 0.13, z, w - 0.24, 0.026, d - 0.24, 0.30)
    slab(['champagne', 'counter'], x, top - 0.093, z, w, 0.06, d, 0.33)
    slab(['pearl', 'counter'], x, top - 0.032, z, w, 0.064, d, 0.33)
  }
  for (const { x, z } of Object.values(islands)) counter(x, z, islandTop.width, islandTop.depth, islandTop.y)
  // Reception has a standing-height stone front and a lower work surface behind it.
  const deskX = -width * 0.26, deskZ = rear + 2.0
  plinth('shadow', { x: deskX, z: deskZ, width: 3.9, depth: 1.30, radius: 0.12 }, 'reception')
  slab(['obsidian', 'reception'], deskX, 0.54, deskZ + 0.39, 4.15, 0.92, 0.64, 0.15)
  slab(['champagne', 'reception'], deskX, 1.03, deskZ + 0.39, 4.20, 0.06, 0.69, 0.15)
  slab(['stone', 'reception'], deskX, 1.11, deskZ + 0.39, 4.26, 0.12, 0.74, 0.15)
  box(['titanium', 'reception'], deskX, 0.78, deskZ - 0.31, 3.96, 0.09, 0.92)
  box(['obsidian', 'reception'], deskX - 1.91, 0.43, deskZ - 0.31, 0.12, 0.70, 0.88)
  brand(deskX, 0.64, deskZ + 0.73, 2.05, 0.385)
  // A recessed valet tray on the marble counter.
  const trayX = deskX - 1.35, trayZ = deskZ + 0.39, trayTop = 1.17
  slab('obsidian', trayX, trayTop + 0.015, trayZ, 0.48, 0.030, 0.36, 0.038)
  for (const x of [trayX - 0.20, trayX + 0.20]) box('titanium', x, trayTop + 0.043, trayZ, 0.016, 0.026, 0.26)
  box('champagne', trayX, trayTop + 0.038, trayZ - 0.13, 0.40, 0.016, 0.016)


  // Layered ceiling raft and two long rows of inset neutral light slots.
  slab('titanium', 0, height - 0.12, 0, width * 0.43, 0.24, depth * 0.82, 1.0)
  slab('warm', 0, height - 0.255, 0, width * 0.43 - 0.12, 0.034, depth * 0.82 - 0.12, 0.98)
  slab('soffit', 0, height - 0.30, 0, width * 0.43 - 0.26, 0.07, depth * 0.82 - 0.26, 0.91)
  for (const sign of [-1, 1]) {
    for (let i = 0; i < 5; i++) {
      const z = (i - 2) * depth / 5
      for (const x of [width * 0.135, width * 0.37]) {
        const y = x < width * 0.2 ? height - 0.35 : height - 0.025
        box('shadow', sign * x, y, z, 0.20, 0.04, depth / 5 - 0.32)
        box('diffuser', sign * x, y - 0.023, z, 0.075, 0.015, depth / 5 - 0.47)
      }
    }
  }

  addDisplayFixtures(geometry)
  const disposeSignage = addRetailSignage(geometry)
  assemble(feet)
  const playerBoundaries = buildNexTechPlayerBoundaries(playerSolids).filter(boundary => !connected || boundary.kind !== 'world-edge')
  zone.userData.playerCollisionBoundaries = playerBoundaries
  return { zone, playerBoundaries, dispose: () => {
    disposeSignage()
    dispose()
  } }
}
