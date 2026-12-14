import { Cache, Material, Mesh, Texture, type BufferGeometry } from 'three'
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js'

type InspectionAsset = Pick<GLTF, 'scene' | 'animations'>
type OwnedAsset = {
  asset: InspectionAsset
  bytes: number
  dispose: () => void
}
type Entry = {
  consumers: number
  download: AbortController
  decoding: boolean
  result: Promise<InspectionAsset>
  owned?: OwnedAsset
}

// Budget decoded image pixels and typed-array buffers, not GLB transfer sizes or GPU allocations.
const entryLimit = 3
const byteBudget = 256 * 1024 ** 2
// Map order is oldest to newest use. A single entry owns the source model for a URL.
const entries = new Map<string, Entry>()

function ownAsset({ scene, animations }: GLTF): OwnedAsset {
  const geometries = new Set<BufferGeometry>()
  const materials = new Set<Material>()
  const textures = new Set<Texture>()
  const images = new Set<ImageBitmap | HTMLImageElement>()
  const buffers = new Set<ArrayBufferLike>()
  scene.traverse(object => {
    if (!(object instanceof Mesh)) return
    geometries.add(object.geometry)
    for (const material of [object.material].flat()) materials.add(material)
  })
  for (const geometry of geometries) {
    const attributes = [geometry.index, ...Object.values(geometry.attributes), ...Object.values(geometry.morphAttributes).flat()]
    for (const attribute of attributes) if (attribute) buffers.add(attribute.array.buffer)
  }
  for (const material of materials) {
    for (const value of Object.values(material)) {
      if (!(value instanceof Texture)) continue
      textures.add(value)
      const image = value.image as ImageBitmap | HTMLImageElement | undefined
      if (image) images.add(image)
    }
  }
  for (const clip of animations) {
    for (const track of clip.tracks) {
      buffers.add(track.times.buffer)
      buffers.add(track.values.buffer)
    }
  }

  let bytes = 0
  for (const buffer of buffers) bytes += buffer.byteLength
  for (const image of images) bytes += image.width * image.height * 4

  return {
    asset: { scene, animations },
    bytes,
    dispose() {
      for (const geometry of geometries) geometry.dispose()
      for (const material of materials) material.dispose()
      for (const texture of textures) texture.dispose()
      // The GLBs use embedded images. If Three's global cache is ever enabled,
      // let that cache own their decoded lifetime.
      if (!Cache.enabled && typeof ImageBitmap !== 'undefined') {
        for (const image of images) if (image instanceof ImageBitmap) image.close()
      }
      scene.clear()
    },
  }
}

function trimCache() {
  let count = 0
  let bytes = 0
  for (const { owned } of entries.values()) {
    if (!owned) continue
    count++
    bytes += owned.bytes
  }
  for (const [url, entry] of entries) {
    if (count <= entryLimit && bytes <= byteBudget) break
    if (entry.consumers || !entry.owned) continue
    const { owned } = entry
    entries.delete(url)
    count--
    bytes -= owned.bytes
    owned.dispose()
  }
}

function createEntry(url: string): Entry {
  const download = new AbortController()
  const entry: Entry = {
    consumers: 0,
    download,
    decoding: false,
    result: Promise.resolve().then(load),
  }
  async function load() {
    try {
      const response = await fetch(url, { signal: download.signal })
      if (!response.ok) throw new Error(`Model request returned ${response.status}`)
      const bytes = await response.arrayBuffer()
      download.signal.throwIfAborted()
      // Once parsing starts, keep it discoverable until it settles. A new consumer
      // of the same URL can share the decode even if the previous viewer left.
      entry.decoding = true
      const absoluteUrl = new URL(url, document.baseURI)
      const gltf = await new GLTFLoader().parseAsync(bytes, new URL('.', absoluteUrl).href)
      const owned = ownAsset(gltf)
      entry.owned = owned
      trimCache()
      return owned.asset
    } catch (error) {
      if (entries.get(url) === entry) entries.delete(url)
      if (download.signal.aborted) throw error
      throw new Error(`Could not load ${url}: ${String(error)}`, { cause: error })
    }
  }
  return entry
}

export function acquireInspectionAsset(url: string) {
  const cached = entries.get(url)
  const entry = cached && !cached.download.signal.aborted ? cached : createEntry(url)
  entry.consumers++
  entries.delete(url)
  entries.set(url, entry)
  let released = false
  return {
    result: entry.result,
    release() {
      if (released) return
      released = true
      // Let the old canvas and its effects detach, and let a Strict Mode replay
      // reclaim the same entry before cancelling its download or disposing it.
      setTimeout(() => {
        entry.consumers--
        if (entry.consumers) return
        if (!entry.decoding) entry.download.abort()
        trimCache()
      }, 0)
    },
  }
}
