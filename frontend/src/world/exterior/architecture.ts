import { CanvasTexture, EquirectangularReflectionMapping, Mesh, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace } from 'three'
import { buildArrival } from './arrival'
import { buildFacade } from './facade'
import { exteriorLayout } from './layout'
import { ExteriorSurfaces } from './surfaces'
import { buildSurroundings } from './surroundings'
import { mountExteriorVegetation } from './vegetation'

function canvas(width: number, height: number) {
  const image = document.createElement('canvas')
  image.width = width
  image.height = height
  const ctx = image.getContext('2d')
  if (!ctx) throw new Error('Exterior graphics unavailable')
  return ctx
}

// A fixed daylight horizon for the curtain wall and metals. Three filters it once per renderer.
function daylight() {
  const ctx = canvas(512, 256)
  const sky = ctx.createLinearGradient(0, 0, 0, 256)
  for (const [stop, color] of [
    [0, '#789cb4'], [0.36, '#b2cbd4'], [0.47, '#f9ecdb'], [0.51, '#d3c7b0'],
    [0.53, '#616e69'], [0.58, '#555e59'], [0.72, '#b2a896'], [1, '#a39889'],
  ] as const) sky.addColorStop(stop, color)
  ctx.fillStyle = sky
  ctx.fillRect(0, 0, 512, 256)
  const sun = ctx.createRadialGradient(195, 96, 2, 195, 96, 94)
  sun.addColorStop(0, '#fff9eb')
  sun.addColorStop(1, '#fff9eb00')
  ctx.fillStyle = sun
  ctx.fillRect(0, 0, 512, 256)
  const map = new CanvasTexture(ctx.canvas)
  map.mapping = EquirectangularReflectionMapping
  map.colorSpace = SRGBColorSpace
  return map
}

export function buildExterior(anisotropy: number, invalidate: () => void, refreshShadows: () => void) {
  const surfaces = new ExteriorSurfaces()
  const environment = daylight()
  buildFacade(surfaces)
  const beds = buildArrival(surfaces)
  const { camera } = surfaces.finish(environment)

  const ctx = canvas(1024, 160)
  ctx.fillStyle = '#fff1d9'
  ctx.font = '108px Georgia, serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('MallVerse', 512, 82)
  const map = new CanvasTexture(ctx.canvas)
  map.colorSpace = SRGBColorSpace
  const geometry = new PlaneGeometry(12.8, 2)
  const material = new MeshBasicMaterial({ map, transparent: true, depthWrite: false, toneMapped: false })
  const brand = new Mesh(geometry, material)
  brand.name = 'MallVerse illuminated wordmark'
  brand.position.set(0, exteriorLayout.canopy.underside + 0.80, exteriorLayout.canopy.z[1] + 0.02)
  surfaces.zone.add(brand)
  const surroundings = buildSurroundings()
  surfaces.zone.add(surroundings.group)
  const releaseMaps = surfaces.loadMaps(anisotropy, invalidate)
  const vegetation = mountExteriorVegetation(surfaces.zone, beds, camera, () => {
    refreshShadows()
    invalidate()
  })
  return {
    zone: surfaces.zone,
    dispose() {
      surroundings.dispose()
      vegetation.dispose()
      releaseMaps()
      surfaces.dispose()
      geometry.dispose()
      material.dispose()
      map.dispose()
      environment.dispose()
    },
  }
}
