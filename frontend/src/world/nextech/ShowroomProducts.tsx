import { useThree } from '@react-three/fiber'
import { useEffect, type Dispatch, type SetStateAction } from 'react'
import { Group } from 'three'
import { productCatalogue } from '../../products/catalog'
import type { ProductDefinition } from '../../products/types'
import { displayLocations } from './displayLocations'
import { acquireShowroomAsset } from './showroomAssetCache'
import { createProductPicker, type ProductSelection } from './productSelection'
import { bindShowroomPointer } from './showroomPointer'

export function ShowroomProducts({ products, onStatus, onAvailable, onHover, onSelect, onReady }: {
  products: readonly ProductDefinition[]
  onStatus: (message: string) => void
  onReady: (ready: readonly ProductDefinition[] | null) => void
  onAvailable: Dispatch<SetStateAction<ProductSelection[]>>
  onHover: (product: ProductSelection | null) => void
  onSelect: (product: ProductSelection | null) => void
}) {
  const get = useThree(state => state.get)
  useEffect(() => {
    const { scene, invalidate, gl } = get()
    const picker = createProductPicker(scene.getObjectByName('NexTech'))
    const stage = gl.domElement.closest<HTMLElement>('.zone-stage')
    const canPick = () => stage?.dataset.selectionLocked !== 'true'
    const unbindPointer = bindShowroomPointer(gl.domElement, () => get().camera, picker.pick, onHover, onSelect, canPick,
      () => stage?.dataset.perspective !== 'overview')
    const controller = new AbortController()
    const group = new Group()
    group.name = 'NexTech products'
    scene.add(group)
    const releases = new Set<() => void>()
    const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    async function populate() {
      const notices: string[] = []
      await nextFrame()
      for (const location of displayLocations) {
        const product = products.find(item => item.id === location.intendedProductId)
        if (!product) continue
        if (controller.signal.aborted) return
        onStatus(`Loading ${product.name}…`)
        const original = productCatalogue.find(item => item.id === product.id)
        const candidates = product.localPreview && original ? [product, original] : [product]
        let loaded = false
        for (const candidate of candidates) {
          const lease = acquireShowroomAsset(candidate, location)
          releases.add(lease.release)
          try {
            const prepared = await lease.result
            if (controller.signal.aborted) return
            // Only the node tree is per renderer. The cache owns its shared resources.
            const display = prepared.display.clone(true)
            const { selection } = prepared
            group.add(display)
            picker.register(display, selection)
            onAvailable(previous => [...previous, selection])
            if (candidate !== product) notices.push(`${product.name} uses the original model.`)
            loaded = true
            invalidate()
            if (!lease.ready) await nextFrame()
            break
          } catch {
            releases.delete(lease.release)
            lease.release()
            if (controller.signal.aborted) return
          }
        }
        if (!loaded) notices.push(`${product.name} is unavailable.`)
      }
      if (!controller.signal.aborted) {
        onStatus(notices.join(' '))
        onReady(products)
      }
    }
    void populate()
    return () => {
      controller.abort()
      unbindPointer()
      picker.clear()
      onReady(null)
      onAvailable([])
      onSelect(null)
      group.removeFromParent()
      for (const release of releases) release()
      invalidate()
    }
  }, [get, onAvailable, onHover, onReady, onSelect, onStatus, products])
  return null
}
