import { CanvasTexture, DoubleSide, MeshStandardMaterial, SRGBColorSpace, Vector2 } from 'three'
import { surfaceMap, type SurfaceImages } from './surfaceMaps'
import { applyArchitecturalUV } from './surfaceUV'

function surfaceTexture(surface: 'stone' | 'titanium') {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 384
  const ctx = canvas.getContext('2d')!
  const pixels = ctx.createImageData(canvas.width, canvas.height)
  // Periodic mineral bands and fine grain keep adjoining slab edges consistent.
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      const u = x / canvas.width * 2 * Math.PI
      const v = y / canvas.height * 2 * Math.PI
      const band = Math.sin(u + v + 0.5 * Math.sin(2 * v) + 0.13 * Math.sin(5 * u + v))
      const grain = Math.sin(x * 13.1 + y * 17.7) * 2
      const value = surface === 'stone'
        ? 62 + grain + 4 * band + 9 * Math.exp(-Math.abs(band) * 60)
        : 204 + 24 * Math.sin(73 * v + 0.5 * Math.sin(u)) + grain
      const i = (y * canvas.width + x) * 4
      pixels.data.set([value, value + 1, value + 2, 255], i)
    }
  }
  ctx.putImageData(pixels, 0, 0)
  const texture = new CanvasTexture(canvas)
  if (surface === 'stone') texture.colorSpace = SRGBColorSpace
  return texture
}

function wordmark() {
  const canvas = document.createElement('canvas')
  canvas.width = 1024
  canvas.height = 192
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#f6ddb3'
  ctx.font = '500 132px system-ui, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('NexTech', 512, 98)
  const texture = new CanvasTexture(canvas)
  texture.colorSpace = SRGBColorSpace
  return texture
}

export function createPalette({ marble, metal }: SurfaceImages, anisotropy: number) {
  const stone = marble ? new MeshStandardMaterial({
    map: surfaceMap(marble.color, anisotropy, true),
    normalMap: surfaceMap(marble.normal, anisotropy), normalScale: new Vector2(0.18, 0.18),
    roughnessMap: surfaceMap(marble.roughness, anisotropy), roughness: 1, metalness: 0,
  }) : new MeshStandardMaterial({ map: surfaceTexture('stone'), roughness: 0.41, metalness: 0 })
  const titanium = metal ? new MeshStandardMaterial({
    map: surfaceMap(metal.color, anisotropy, true),
    normalMap: surfaceMap(metal.normal, anisotropy), normalScale: new Vector2(0.24, 0.24),
    roughnessMap: surfaceMap(metal.roughness, anisotropy), roughness: 1,
    // A small diffuse contribution keeps the satin finish legible in recessed bays.
    metalnessMap: surfaceMap(metal.metalness, anisotropy), metalness: 0.90,
  }) : new MeshStandardMaterial({
    color: '#a3a3a4', roughness: 0.56, metalness: 0.70, roughnessMap: surfaceTexture('titanium'),
  })
  if (marble) applyArchitecturalUV(stone, 'marble')
  if (metal) applyArchitecturalUV(titanium, 'metal')
  const finish = (color: string, roughness: number, metalness = 0) =>
    new MeshStandardMaterial({ color, roughness, metalness })
  const lamp = (color: string, intensity: number) =>
    new MeshStandardMaterial({ color, emissive: color, emissiveIntensity: intensity })
  return {
    obsidian: finish('#29292b', 0.34, 0.30),
    shadow: finish('#222225', 0.75),
    wall: finish('#625f5c', 0.71, 0.12),
    pearl: finish('#dedbd1', 0.33, 0.16),
    titanium,
    champagne: finish('#ba9b70', 0.32, 0.75),
    stone,
    glass: new MeshStandardMaterial({ color: '#c7dbdc', roughness: 0.11, metalness: 0.23,
      transparent: true, opacity: 0.16, depthWrite: false, side: DoubleSide }),
    warm: lamp('#ffdaaa', 1.4),
    diffuser: lamp('#fff5e5', 1.9),
    sign: new MeshStandardMaterial({ map: wordmark(), transparent: true, alphaTest: 0.15,
      emissive: '#e6cea3', emissiveIntensity: 0.28, roughness: 0.45 }),
  }
}
