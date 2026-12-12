import { CanvasTexture, Mesh, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace } from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import type { showroomGeometry } from './geometry'
import { islands, islandTop, layout, wallBay } from './layout'

const categories = [
  'Audio', 'Smartphones & Tablets', 'Tablets',
  'Television', 'Wearables', 'Computing & Monitors',
] as const
type Category = (typeof categories)[number]
type Sign = Category | 'nextech' | 'collection'
type Region = { x: number; y: number; width: number; height: number }

function signAtlas() {
  const canvas = document.createElement('canvas')
  canvas.width = 1024
  canvas.height = 512
  const ctx = canvas.getContext('2d')!
  const regions = new Map<Sign, Region>()
  function area(sign: Sign, x: number, y: number, width: number, height: number, draw: () => void) {
    // Inset each region so nearby artwork cannot bleed into it during minification.
    const padding = 4
    regions.set(sign, { x: x + padding, y: y + padding, width: width - 2 * padding, height: height - 2 * padding })
    ctx.save()
    ctx.translate(x, y)
    ctx.beginPath()
    ctx.rect(0, 0, width, height)
    ctx.clip()
    draw()
    ctx.restore()
  }

  categories.forEach((label, i) => {
    area(label, i % 2 * 512, Math.floor(i / 2) * 90, 512, 90, () => {
      ctx.fillStyle = '#30302e'
      ctx.fillRect(0, 0, 512, 90)
      ctx.fillStyle = '#ba9b70'
      ctx.fillRect(22, 31, 3, 28)
      ctx.fillStyle = '#efe7d7'
      ctx.font = '500 36px system-ui, sans-serif'
      ctx.textBaseline = 'middle'
      ctx.fillText(label, 41, 46)
    })
  })

  for (const [i, sign] of (['nextech', 'collection'] as const).entries()) {
    area(sign, i * 512, 288, 512, 216, () => {
      const gradient = ctx.createLinearGradient(0, 0, 512, 216)
      gradient.addColorStop(0, '#232524')
      gradient.addColorStop(1, '#101113')
      ctx.fillStyle = gradient
      ctx.fillRect(0, 0, 512, 216)
      ctx.lineWidth = 1.2
      for (let line = 0; line < 10; line++) {
        ctx.strokeStyle = `rgba(198, 159, 103, ${0.26 + line * 0.043})`
        ctx.beginPath()
        if (sign === 'nextech') {
          ctx.moveTo(284 + line * 12, 232)
          ctx.bezierCurveTo(356 + line * 12, 94, 404 + line * 12, 144, 516 + line * 10, -32)
        } else {
          ctx.ellipse(493, 71, 111 + line * 7, 43 + line * 5, -Math.PI / 3, 0, Math.PI * 2)
        }
        ctx.stroke()
      }
      ctx.fillStyle = '#bca486'
      ctx.fillRect(35, 58, 32, 2)
      ctx.fillStyle = '#eee5d5'
      ctx.font = '500 52px system-ui, sans-serif'
      ctx.fillText(sign === 'nextech' ? 'NexTech' : 'Explore', 34, 119)
      ctx.fillStyle = '#d5c6ae'
      ctx.font = '500 18px system-ui, sans-serif'
      ctx.letterSpacing = '3px'
      ctx.fillText(sign === 'nextech' ? 'ELECTRONICS SHOWROOM' : 'THE NEXTECH COLLECTION', 36, 153)
    })
  }

  const map = new CanvasTexture(canvas)
  map.colorSpace = SRGBColorSpace
  map.name = 'NexTech signage atlas'
  return { map, regions }
}

export function addRetailSignage({ zone, box }: Pick<ReturnType<typeof showroomGeometry>, 'zone' | 'box'>) {
  const { map, regions } = signAtlas()
  const panels: PlaneGeometry[] = []
  function panel(
    sign: Sign, x: number, y: number, z: number, width: number, yaw: number,
    thickness = 0.028, doubleSided = false,
  ) {
    const region = regions.get(sign)!
    const height = width * region.height / region.width
    box('obsidian', x, y, z, width + 0.04, height + 0.04, thickness, yaw)
    for (const angle of doubleSided ? [yaw, yaw + Math.PI] : [yaw]) {
      const plane = new PlaneGeometry(width, height)
      const uv = plane.getAttribute('uv')
      for (let i = 0; i < uv.count; i++) {
        uv.setXY(i, (region.x + uv.getX(i) * region.width) / map.image.width,
          1 - (region.y + (1 - uv.getY(i)) * region.height) / map.image.height)
      }
      const face = thickness / 2 + 0.001
      plane.rotateY(angle).translate(x + Math.sin(angle) * face, y, z + Math.cos(angle) * face)
      panels.push(plane)
    }
  }

  for (const [i, label] of categories.entries()) {
    const side = i < 3 ? -1 : 1
    const z = (i % 3 - 1) * wallBay.spacing
    panel(label, side * (layout.width / 2 - 0.177), 3.57, z, 2.42, -side * Math.PI / 2, 0.034)
  }

  for (const [island, label] of [
    [islands.mobile, 'Smartphones & Tablets'], [islands.computing, 'Computing & Monitors'],
    [islands.audio, 'Audio'], [islands.wearables, 'Wearables'],
  ] as const) {
    const width = 0.90
    const region = regions.get(label)!
    const y = islandTop.y + (width * region.height / region.width + 0.04) / 2
    panel(label, island.x + (island === islands.wearables ? -0.78 : 0), y, island.z + 0.54, width, 0, 0.028, true)
  }

  panel('nextech', -1.53, 1.25, -layout.depth / 2 + 0.27, 2.52, 0, 0.06)
  panel('collection', 1.53, 1.25, -layout.depth / 2 + 0.27, 2.52, 0, 0.06)

  const geometry = mergeGeometries(panels)
  for (const plane of panels) plane.dispose()
  const material = new MeshBasicMaterial({ map })
  const mesh = new Mesh(geometry, material)
  mesh.name = 'NexTech retail signage'
  zone.add(mesh)
  return () => {
    zone.remove(mesh)
    geometry.dispose()
    material.dispose()
    map.dispose()
  }
}
