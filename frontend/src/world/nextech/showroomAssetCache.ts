import type { ProductDefinition } from '../../products/types'
import type { DisplayLocation } from './displayLocations'
import { placementCacheKey } from './productPlacement'
import { prepareShowroomProduct } from './showroomProduct'

type Prepared = Awaited<ReturnType<typeof prepareShowroomProduct>>
type Entry = {
  users: number
  controller: AbortController
  preparing: boolean
  result: Promise<Prepared>
  prepared?: Prepared
}

// Two current collections have 15 unique variants. This budget adds at most
// 64 MiB of estimated decoded data to the inspection cache's separate 256 MiB.
const entryLimit = 16
const byteBudget = 64 * 1024 ** 2
const entries = new Map<string, Entry>()

function trimCache() {
  let count = 0
  let bytes = 0
  for (const { prepared } of entries.values()) {
    if (prepared) {
      count++
      bytes += prepared.retainedBytes
    }
  }
  for (const [key, entry] of entries) {
    if (count <= entryLimit && bytes <= byteBudget) break
    const { prepared } = entry
    if (entry.users || !prepared) continue
    entries.delete(key)
    count--
    bytes -= prepared.retainedBytes
    prepared.dispose()
    prepared.display.clear()
  }
}

function createEntry(key: string, product: ProductDefinition, location: DisplayLocation): Entry {
  const controller = new AbortController()
  const entry: Entry = { users: 0, controller, preparing: false, result: Promise.resolve().then(load) }
  async function load() {
    try {
      const response = await fetch(product.modelUrl, { signal: controller.signal })
      if (!response.ok) throw new Error(`Model request returned ${response.status}`)
      const bytes = await response.arrayBuffer()
      controller.signal.throwIfAborted()
      // Once decoding begins, share the in-flight preparation with any new visit.
      entry.preparing = true
      const prepared = await prepareShowroomProduct(bytes, product, location)
      entry.prepared = prepared
      trimCache()
      return prepared
    } catch (error) {
      // Fallbacks have their own keys. A failed premium URL stays retryable.
      if (entries.get(key) === entry) entries.delete(key)
      throw error
    }
  }
  return entry
}

export function acquireShowroomAsset(product: ProductDefinition, location: DisplayLocation) {
  const key = JSON.stringify([product.id, product.modelUrl, !!product.localPreview,
    product.camera?.modelPitchDegrees ?? 0, placementCacheKey(location)])
  const cached = entries.get(key)
  const entry = cached && !cached.controller.signal.aborted ? cached : createEntry(key, product, location)
  entry.users++
  entries.delete(key)
  entries.set(key, entry)
  let released = false
  return {
    ready: !!entry.prepared,
    result: entry.result,
    release() {
      if (released) return
      released = true
      // Let an unmount or a Strict Mode replay detach its scene before eviction.
      setTimeout(() => {
        entry.users--
        if (entry.users) return
        if (!entry.preparing) entry.controller.abort()
        trimCache()
      }, 0)
    },
  }
}
