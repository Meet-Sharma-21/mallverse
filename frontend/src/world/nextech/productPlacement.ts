import { Box3, Group, MathUtils, Mesh, Quaternion, Raycaster, Vector3, type Object3D } from 'three'
import type { ProductDefinition } from '../../products/types'
import type { CatalogueProductId } from '../../products/catalog'
import { cradle, type DisplayLocation } from './displayLocations'
import type { ProductSelection } from './productSelection'

export const defaultProductScale = { laptop: 50, tablet: 35 } as const satisfies Record<string, number>

type Fit = { axis: 'x' | 'y'; metres: number; yaw?: number; previewYaw?: number }
const fits: Readonly<Record<CatalogueProductId, Fit>> = {
  'ELEC-SP-001': { axis: 'y', metres: 0.160, yaw: 180 },
  'ELEC-LP-001': { axis: 'x', metres: defaultProductScale.laptop / 100 },
  'ELEC-TAB-001': { axis: 'y', metres: defaultProductScale.tablet / 100 },
  'ELEC-SW-001': { axis: 'y', metres: 0.049 },
  'ELEC-HP-001': { axis: 'y', metres: 0.320 },
  'ELEC-EB-001': { axis: 'x', metres: 0.053 },
  'ELEC-TV-001': { axis: 'x', metres: 1.230, yaw: 180, previewYaw: 0 },
  'ELEC-MON-001': { axis: 'x', metres: 0.810, previewYaw: -45 },
}

export function placementCacheKey(location: DisplayLocation) {
  return JSON.stringify([location, fits[location.intendedProductId], cradle])
}

function bounds(object: Object3D) {
  return new Box3().setFromObject(object, true)
}

function selectedBounds(object: Object3D, include: (vertex: Vector3) => boolean) {
  const box = new Box3()
  const vertex = new Vector3()
  object.traverse(mesh => {
    if (!(mesh instanceof Mesh)) return
    const positions = mesh.geometry.getAttribute('position')
    for (let i = 0; i < positions.count; i++) {
      mesh.getVertexPosition(i, vertex).applyMatrix4(mesh.matrixWorld)
      if (include(vertex)) box.expandByPoint(vertex)
    }
  })
  return box
}

export function placeProduct(model: Group, product: ProductDefinition, location: DisplayLocation) {
  const fit = fits[location.intendedProductId]
  const preview = !!product.localPreview
  const facing = new Group()
  facing.add(model)
  facing.rotation.y = MathUtils.degToRad((preview ? fit.previewYaw : undefined) ?? fit.yaw ?? 0)
  const watch = location.fixture === 'watch'
  if (preview && watch) {
    // The case face defines upright axes even though the authored strap loop is tilted.
    facing.quaternion.copy(model.getObjectByName('Object_4')!.getWorldQuaternion(new Quaternion())).invert()
  }

  const rails = location.fixture === 'phone' || location.fixture === 'tablet' ? cradle[location.fixture] : undefined
  const stylus = preview && location.fixture === 'tablet' ? model.getObjectByName('Object_4') : undefined
  const accessory = new Group()
  if (stylus) accessory.attach(stylus)
  const body = bounds(facing)
  let reference = body
  if (watch) {
    if (preview) reference = bounds(model.getObjectByName('Object_6')!)
    else {
      // The original is a single mesh. Its broad front casing projects beyond the narrow strap.
      const center = body.getCenter(new Vector3()), size = body.getSize(new Vector3())
      reference = selectedBounds(facing, v => v.z > center.z + size.z * 0.28
        && Math.abs(v.x - center.x) > size.x * 0.30)
    }
  }
  const scale = fit.metres / reference.getSize(new Vector3())[fit.axis]
  if (!Number.isFinite(scale) || scale <= 0) throw new Error('Invalid product measurement')
  const tilted = new Group()
  tilted.add(facing)
  tilted.scale.setScalar(scale)
  if (rails) tilted.rotation.x = -cradle.recline
  const box = bounds(tilted)
  const center = box.getCenter(new Vector3())
  const offset = new Vector3(-center.x, -box.min.y, -center.z)
  if (rails) {
    const foot = selectedBounds(tilted, v => v.y <= box.min.y + 0.004)
    offset.z = 0.020 - foot.getCenter(new Vector3()).z
    // Measure the actual rear casing at each support rail. This also accounts for
    // the different case thicknesses in the two collections.
    const deckY = location.hostSurfaceY + location.base.height
    const seatRise = location.position[1] - deckY
    const contactY = rails.height * 0.75
    const backZ = cradle.backIntercept - contactY * Math.tan(cradle.recline)
      + cradle.backThickness / (2 * Math.cos(cradle.recline))
    const rearHits = [-rails.railX, rails.railX].flatMap(x => {
      const ray = new Raycaster(new Vector3(center.x + x, box.min.y + contactY - seatRise, box.min.z - 0.01),
        new Vector3(0, 0, 1))
      const hit = ray.intersectObject(tilted)[0]
      return hit ? [hit.point.z] : []
    })
    if (rearHits.length) offset.z = backZ - Math.min(...rearHits)
  }
  if (watch) {
    // Rest the inner roof of the loop on the saddle at its centre section.
    const roof = selectedBounds(tilted, v => Math.abs(v.z - center.z) < 0.004 && v.y > center.y)
    if (!roof.isEmpty()) offset.y = -roof.min.y
  }

  tilted.position.copy(offset)

  const display = new Group()
  display.name = location.id
  const selection: ProductSelection = { productId: location.intendedProductId, displayLocationId: location.id,
    collection: preview ? 'premium' : 'original' }
  display.userData = { ...selection, metresPerModelUnit: scale }
  display.add(tilted)
  if (stylus) {
    // Turn the pencil's long axis onto the deck, then ground its actual lowest vertex.
    const pencil = bounds(accessory)
    const tipBand = pencil.getSize(new Vector3()).y * 0.025
    const tip = selectedBounds(accessory, v => v.y > pencil.max.y - tipBand).getCenter(new Vector3())
    const end = selectedBounds(accessory, v => v.y < pencil.min.y + tipBand).getCenter(new Vector3())
    accessory.quaternion.setFromUnitVectors(tip.sub(end).normalize(), new Vector3(1, 0, 0))
    accessory.scale.setScalar(scale)
    const laid = bounds(accessory), middle = laid.getCenter(new Vector3())
    accessory.position.set(-middle.x, location.hostSurfaceY + location.base.height - location.position[1] - laid.min.y,
      location.base.depth * 0.30 - middle.z)
    display.add(accessory)
  }
  display.position.set(...location.position)
  display.rotation.y = location.yaw
  return { display, selection }
}
