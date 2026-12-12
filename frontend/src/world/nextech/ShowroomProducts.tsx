import { useThree } from '@react-three/fiber'
import { useEffect } from 'react'
import { Group } from 'three'
import { productCatalogue } from '../../products/catalog'
import type { ProductDefinition } from '../../products/types'
import { displayLocations } from './displayLocations'
import { loadShowroomProduct } from './showroomProduct'

export function ShowroomProducts({ products, onStatus }: {
  products: readonly ProductDefinition[]
  onStatus: (message: string) => void
}) {
  const get = useThree(state => state.get)
  useEffect(() => {
    const { scene, invalidate } = get()
    const controller = new AbortController()
    const group = new Group()
    group.name = 'NexTech products'
    scene.add(group)
    const releases: Array<() => void> = []
    async function populate() {
      const notices: string[] = []
      for (const location of displayLocations) {
        const product = products.find(item => item.id === location.intendedProductId)
        if (!product) continue
        // Let architecture and each previous upload paint before starting the next decode.
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
        if (controller.signal.aborted) return
        onStatus(`Loading ${product.name}…`)
        const original = productCatalogue.find(item => item.id === product.id)
        const candidates = product.localPreview && original ? [product, original] : [product]
        let loaded = false
        for (const candidate of candidates) {
          try {
            const { display, dispose } = await loadShowroomProduct(candidate, location, controller.signal)
            if (controller.signal.aborted) { dispose(); return }
            group.add(display)
            releases.push(dispose)
            if (candidate !== product) notices.push(`${product.name} uses the original model.`)
            loaded = true
            invalidate()
            break
          } catch {
            if (controller.signal.aborted) return
          }
        }
        if (!loaded) notices.push(`${product.name} is unavailable.`)
      }
      if (!controller.signal.aborted) onStatus(notices.join(' '))
    }
    void populate()
    return () => {
      controller.abort()
      group.removeFromParent()
      for (const release of releases) release()
      invalidate()
    }
  }, [get, onStatus, products])
  return null
}
