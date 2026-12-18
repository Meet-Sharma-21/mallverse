import type { Object3D } from 'three'
import { productCatalogue } from '../../products/catalog'
import type { ProductDefinition } from '../../products/types'
import { displayLocations } from './displayLocations'
import type { ProductSelection } from './productSelection'
import { acquireShowroomAsset } from './showroomAssetCache'

export function loadShowroomDisplays(
  products: readonly ProductDefinition[],
  onDisplay: (display: Object3D, selection: ProductSelection, product: ProductDefinition) => void,
  onStatus: (message: string) => void,
  onReady: () => void,
  prepare?: (display: Object3D, signal: AbortSignal) => Promise<void>,
) {
  const controller = new AbortController()
  const { signal } = controller
  const releases = new Set<() => void>()
  const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  async function populate() {
    const notices: string[] = []
    await nextFrame()
    for (const location of displayLocations) {
      const product = products.find(item => item.id === location.intendedProductId)
      if (!product) continue
      if (signal.aborted) return
      onStatus(`Loading ${product.name}…`)
      const original = productCatalogue.find(item => item.id === product.id)
      const candidates = product.localPreview && original ? [product, original] : [product]
      let loaded = false
      for (const candidate of candidates) {
        const lease = acquireShowroomAsset(candidate, location)
        releases.add(lease.release)
        try {
          const prepared = await lease.result
          if (signal.aborted) return
          const display = prepared.display.clone(true)
          if (prepare) await prepare(display, signal)
          if (signal.aborted) return
          onDisplay(display, prepared.selection, candidate)
          if (candidate !== product) notices.push(`${product.name} uses the original model.`)
          loaded = true
          if (!lease.ready) await nextFrame()
          break
        } catch {
          releases.delete(lease.release)
          lease.release()
          if (signal.aborted) return
        }
      }
      if (!loaded) notices.push(`${product.name} is unavailable.`)
    }
    if (!signal.aborted) {
      onStatus(notices.join(' '))
      onReady()
    }
  }
  void populate()
  return () => {
    controller.abort()
    for (const release of releases) release()
  }
}
