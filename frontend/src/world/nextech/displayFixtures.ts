import { displayLocations } from './displayLocations'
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
      const across = fixture === 'phone' ? 0.049 : 0.106
      const armHeight = fixture === 'phone' ? 0.145 : 0.205
      for (const u of [-across, across]) {
        detail('shadow', u, 0.011, 0.018, 0.024, 0.022, 0.065)
        detail('titanium', u, 0.021, 0.046, 0.024, 0.042, 0.012)
        detail('titanium', u, armHeight / 2, -0.035, 0.018, armHeight + 0.012, 0.025, -0.27)
      }
    } else if (fixture === 'headphone' || fixture === 'watch') {
      const rise = supportY - deck
      const hanging = fixture === 'headphone'
      const saddleHeight = hanging ? 0.024 : 0.038
      detail('titanium', 0, (rise - saddleHeight) / 2, 0, 0.036, rise - saddleHeight, 0.034)
      detail('shadow', 0, rise - saddleHeight / 2, 0,
        hanging ? 0.14 : 0.062, saddleHeight, hanging ? 0.065 : 0.073)
    } else if (fixture === 'tray') {
      detail('shadow', 0, 0.009, -0.10, 0.26, 0.018, 0.023)
      for (const u of [-0.12, 0.12]) detail('shadow', u, 0.009, 0.002, 0.02, 0.018, 0.185)
    }
    // Flat pads reserve space for the existing feet or base supplied with a device.
  }
}
