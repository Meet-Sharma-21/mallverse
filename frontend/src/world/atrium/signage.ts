import {
  BufferGeometry, CanvasTexture, Float32BufferAttribute, Mesh, MeshBasicMaterial, SRGBColorSpace,
} from 'three'
import { storefronts } from './layout'

const names = {
  nextech: 'NexTech',
  'harvest-hall': 'Harvest Hall',
  'aurel-atelier': 'Aurel Atelier',
  'vector-motor-gallery': 'Vector Motor Gallery',
  'lumen-jewels': 'Lumen Jewels',
} as const

export function createAtriumSigns() {
  const canvas = document.createElement('canvas')
  canvas.width = 768
  canvas.height = 512
  const context = canvas.getContext('2d')
  if (!context) return null
  const signs: { label: string; x: number; y: number; z: number; normalX: number; width: number }[] = storefronts.map(({ id, entrance, faces, width }) => ({
    label: names[id], x: entrance[0], z: entrance[1], y: 3.81,
    normalX: faces === 'east' ? 1 : faces === 'west' ? -1 : 0, width: Math.max(3.7, width),
  }))
  signs.push({ label: 'MallVerse', x: 0, z: 28.47, y: 5.94, normalX: 0, width: 5.3 })
  const positions: number[] = [], uvs: number[] = []
  const rowHeight = 80
  signs.forEach(({ label, x, y, z, normalX, width }, index) => {
    context.fillStyle = index === signs.length - 1 ? '#fff3d9' : '#e6d1ae'
    context.font = index === signs.length - 1 ? '57px Georgia, serif' : '500 47px system-ui, sans-serif'
    context.textAlign = 'center'
    context.textBaseline = 'middle'
    context.fillText(label, canvas.width / 2, index * rowHeight + rowHeight / 2, canvas.width - 60)
    const v0 = 1 - (index + 1) * rowHeight / canvas.height
    const v1 = 1 - index * rowHeight / canvas.height
    // The local right direction follows the audience-facing portal normal.
    for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 0], [1, 1], [0, 1]]) {
      const distance = (u - 0.5) * width
      const toward = index === signs.length - 1 ? 0 : -0.045
      positions.push(x + (normalX === 0 ? distance : -0.045 * normalX),
        y + (v - 0.5) * 0.61, z + (normalX === 0 ? toward : -distance * normalX))
      uvs.push(u, v ? v1 : v0)
    }
  })
  const map = new CanvasTexture(canvas)
  map.colorSpace = SRGBColorSpace
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2))
  const material = new MeshBasicMaterial({ map, transparent: true, depthWrite: false })
  const mesh = new Mesh(geometry, material)
  mesh.name = 'Atrium entrance and storefront lettering'
  return { mesh, dispose: () => { map.dispose(); material.dispose(); geometry.dispose() } }
}
