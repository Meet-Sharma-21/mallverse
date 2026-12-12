import type { CatalogueProductId } from '../../products/catalog'
import { islands, islandTop, wallBay, wallShelf } from './layout'
import { shelfLights } from './staticLighting'

const bases = {
  compact: { width: 0.48, depth: 0.36, height: 0.030, radius: 0.038 },
  desktop: { width: 0.90, depth: 0.52, height: 0.034, radius: 0.045 },
  television: { width: 1.38, depth: 0.54, height: 0.026, radius: 0.040 },
} as const

export const cradle = {
  recline: 0.27, backIntercept: 0.016, backThickness: 0.014,
  phone: { railX: 0.023, height: 0.088 },
  tablet: { railX: 0.069, height: 0.175 },
} as const

type Fixture = 'phone' | 'tablet' | 'watch' | 'tray' | 'flat'

export interface DisplayLocation {
  id: string
  intendedProductId: CatalogueProductId
  fixture: Fixture
  base: (typeof bases)[keyof typeof bases]
  /** World position of the placement origin on the support surface, in metres. */
  position: readonly [x: number, y: number, z: number]
  /** Rotation about Y in radians. The display faces local +Z. */
  yaw: number
  /** Clear display envelope in local axes. Check the real model bounds before fitting. */
  footprint: { width: number; depth: number }
  /** Height of the existing counter or shelf underneath the fixture. */
  hostSurfaceY: number
}

function location(
  id: string, intendedProductId: DisplayLocation['intendedProductId'], fixture: Fixture,
  baseName: keyof typeof bases, x: number, z: number, hostSurfaceY: number, yaw: number, supportRise = 0,
): DisplayLocation {
  const base = bases[baseName]
  return {
    id, intendedProductId, fixture, base, hostSurfaceY, yaw,
    position: [x, hostSurfaceY + base.height + supportRise, z],
    footprint: fixture === 'tray' ? { width: 0.22, depth: 0.17 }
      : { width: base.width - 0.04, depth: base.depth - 0.04 },
  }
}

const top = islandTop.y
const offset = 0.62
export const displayLocations: readonly DisplayLocation[] = [
  location('mobile-phone', 'ELEC-SP-001', 'phone', 'compact', islands.mobile.x - offset, islands.mobile.z, top, 0, 0.022),
  location('mobile-tablet', 'ELEC-TAB-001', 'tablet', 'compact', islands.mobile.x + offset, islands.mobile.z, top, 0, 0.022),
  location('computing-laptop', 'ELEC-LP-001', 'flat', 'desktop', islands.computing.x - offset, islands.computing.z, top, 0),
  location('computing-monitor', 'ELEC-MON-001', 'flat', 'desktop', islands.computing.x + offset, islands.computing.z, top, 0),
  location('audio-headphones', 'ELEC-HP-001', 'flat', 'compact', islands.audio.x - offset, islands.audio.z, top, 0),
  location('audio-earbuds', 'ELEC-EB-001', 'tray', 'compact', islands.audio.x + offset, islands.audio.z, top, 0),
  location('wearables-watch', 'ELEC-SW-001', 'watch', 'compact', islands.wearables.x, islands.wearables.z, top, 0, 0.12),
  location('wall-television', 'ELEC-TV-001', 'flat', 'television',
    wallShelf.x, -wallBay.spacing, shelfLights.levels[0] + wallShelf.thickness / 2, -Math.PI / 2),
]
