import { Box3, Mesh, type Intersection, type Object3D, type Raycaster, type Vector3 } from 'three'
import type { CatalogueProductId } from '../../products/catalog'

export type ProductSelection = Readonly<{
  productId: CatalogueProductId
  displayLocationId: string
  collection: 'original' | 'premium'
}>

export function createProductPicker(architecture?: Object3D) {
  const blockers: Mesh[] = []
  architecture?.traverseVisible(object => {
    // Storefront glass and cutout lettering let customers see through them.
    if (object instanceof Mesh && [object.material].flat().some(material =>
      material.visible && !material.transparent)) blockers.push(object)
  })

  const displays: Array<{ selection: ProductSelection; bounds: Box3; meshes: Mesh[] }> = []
  const hits: Intersection[] = []
  return {
    register(display: Object3D, selection: ProductSelection) {
      const meshes: Mesh[] = []
      display.updateWorldMatrix(true, true)
      display.traverseVisible(object => {
        if (object instanceof Mesh && [object.material].flat().some(material => material.visible)) {
          meshes.push(object)
        }
      })
      // Cache conservative world bounds once for these static displays, including detached accessories.
      displays.push({ selection, bounds: new Box3().setFromObject(display), meshes })
    },

    pick(raycaster: Raycaster, point?: Vector3): ProductSelection | null {
      const far = raycaster.far
      let nearest: ProductSelection | null = null
      try {
        for (const display of displays) {
          if (!raycaster.ray.intersectsBox(display.bounds)) continue
          hits.length = 0
          const hit = raycaster.intersectObjects(display.meshes, false, hits)[0]
          if (!hit) continue
          raycaster.far = hit.distance
          nearest = display.selection
          point?.copy(hit.point)
        }
        if (!nearest) return null
        hits.length = 0
        raycaster.intersectObjects(blockers, false, hits)
        return hits.some(({ object, face }) => {
          const { material } = object as Mesh
          const surface = Array.isArray(material) ? material[face?.materialIndex ?? 0] : material
          return surface?.visible && !surface.transparent
        }) ? null : nearest
      } finally {
        hits.length = 0
        raycaster.far = far
      }
    },

    clearDisplays() { displays.length = 0 },

    clear() {
      displays.length = 0
      blockers.length = 0
    },
  }
}
