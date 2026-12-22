import {
  LinearFilter, LinearMipmapLinearFilter, NoColorSpace, RepeatWrapping, SRGBColorSpace, Texture,
} from 'three'

// Share source images across visits. GPU textures belong to the scene that creates them.
const images = new Map<string, Promise<HTMLImageElement>>()

function image(folder: string, prefix: string, channel: string) {
  const url = `${import.meta.env.BASE_URL}textures/materials/${folder}/${prefix}_${channel}.jpg`
  const cached = images.get(url)
  if (cached) return cached

  const pending = new Promise<HTMLImageElement>((resolve, reject) => {
    const source = new Image()
    source.onload = () => resolve(source)
    source.onerror = () => reject(new Error(`Could not load ${url}`))
    source.src = url
  }).catch((error: unknown) => {
    images.delete(url)
    throw error
  })
  images.set(url, pending)
  return pending
}

export type SharedSurfaces = ReadonlyMap<string, Promise<Texture | null>>

export async function loadSurfaceImages(shared?: SharedSurfaces | null) {
  async function source(folder: string, prefix: string, channel: string) {
    const map = await shared?.get(`${folder}/${prefix}_${channel}.jpg`)
    return map ?? image(folder, prefix, channel)
  }
  function channels(folder: string, prefix: string) {
    return ['Color', 'NormalGL', 'Roughness'].map(channel => source(folder, prefix, channel))
  }
  const [marble, metal] = await Promise.all([
    Promise.all(channels('marble016', 'Marble016_2K-JPG'))
      .then(([color, normal, roughness]) => ({ color, normal, roughness })).catch(() => null),
    Promise.all([...channels('metal009', 'Metal009_1K-JPG'), source('metal009', 'Metal009_1K-JPG', 'Metalness')])
      .then(([color, normal, roughness, metalness]) => ({ color, normal, roughness, metalness })).catch(() => null),
  ])
  return { marble, metal }
}

export type SurfaceImages = Awaited<ReturnType<typeof loadSurfaceImages>>

export function surfaceMap(source: HTMLImageElement | Texture, anisotropy: number, color = false) {
  // Give the showroom a disposable handle while sharing the decoded source
  // and Three's matching GPU texture with the connected exterior.
  if (source instanceof Texture) return source.clone()
  const texture = new Texture(source)
  texture.name = source.src.split('/').pop() ?? ''
  texture.colorSpace = color ? SRGBColorSpace : NoColorSpace
  texture.wrapS = texture.wrapT = RepeatWrapping
  texture.minFilter = LinearMipmapLinearFilter
  texture.magFilter = LinearFilter
  texture.anisotropy = anisotropy
  texture.needsUpdate = true
  return texture
}
