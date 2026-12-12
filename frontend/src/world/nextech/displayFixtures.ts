import { cradle, displayLocations } from './displayLocations'
import type { showroomGeometry } from './geometry'

export function addDisplayFixtures({ box, slab }: Pick<ReturnType<typeof showroomGeometry>, 'box' | 'slab'>) {
  for (const display of displayLocations) {
    const { base, hostSurfaceY, yaw, position, fixture } = display
    const [x, supportY, z] = position
    slab('obsidian', x, hostSurfaceY + base.height / 2, z, base.width, base.height, base.depth, base.radius, yaw)
    const deck = hostSurfaceY + base.height
    const c = Math.cos(yaw), s = Math.sin(yaw)

    function detail(
      finish: 'champagne' | 'titanium' | 'shadow', u: number, y: number, v: number,
      width: number, height: number, depth: number, tilt = 0,
    ) {
      box(finish, x + u * c + v * s, deck + y, z - u * s + v * c, width, height, depth, yaw, tilt)
    }

    // A flush metal inlay defines the front edge without taking up support space.
    detail('champagne', 0, -0.010, base.depth / 2 + 0.002, base.width * 0.55, 0.008, 0.004)
    if (fixture === 'phone' || fixture === 'tablet') {
      const { railX: across, height: armHeight } = cradle[fixture]
      for (const u of [-across, across]) {
        detail('shadow', u, 0.011, 0.018, 0.024, 0.022, 0.065)
        detail('titanium', u, 0.021, 0.037, 0.019, 0.032, 0.012)
        detail('titanium', u, armHeight / 2, cradle.backIntercept - armHeight / 2 * Math.tan(cradle.recline),
          0.018, armHeight + 0.006, cradle.backThickness, -cradle.recline)
      }
    } else if (fixture === 'watch') {
      // A side-mounted saddle passes through the strap loop, leaving its bottom clear.
      const rise = supportY - deck
      detail('titanium', -0.043, rise / 2 - 0.005, 0, 0.012, rise - 0.010, 0.018)
      detail('titanium', -0.026, rise - 0.013, 0, 0.041, 0.008, 0.018)
      detail('shadow', 0, rise - 0.008, 0, 0.036, 0.016, 0.024)
    } else if (fixture === 'tray') {
      detail('shadow', 0, 0.009, -0.10, 0.26, 0.018, 0.023)
      for (const u of [-0.12, 0.12]) detail('shadow', u, 0.009, 0.002, 0.02, 0.018, 0.185)
    }
    // Flat pads reserve space for the existing feet or base supplied with a device.
  }
}
