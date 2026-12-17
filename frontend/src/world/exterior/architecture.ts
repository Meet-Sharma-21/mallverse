import { CanvasTexture, Mesh, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace } from 'three'
import { buildArrival } from './arrival'
import { buildEntranceDoors } from './entranceDoors'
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

export type ExteriorBuildOptions = {
  connectedPortal?: boolean
  onVegetationReady?: () => void
}

export function buildExterior(
  anisotropy: number,
  invalidate: () => void,
  refreshShadows: () => void,
  options: ExteriorBuildOptions = {},
) {
  const connected = options.connectedPortal === true
  const surfaces = new ExteriorSurfaces(connected)
  buildFacade(surfaces, connected)
  const beds = buildArrival(surfaces, connected)
  const boundaries = surfaces.finish()
  const doors = buildEntranceDoors(boundaries, invalidate, refreshShadows)
  surfaces.zone.add(doors.group)
  surfaces.zone.userData.entranceDoors = doors

  const ctx = canvas(1024, 160)
  ctx.fillStyle = '#fff4e2'
  ctx.font = '108px Georgia, serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('MallVerse', 512, 82)
  const map = new CanvasTexture(ctx.canvas)
  map.colorSpace = SRGBColorSpace
  const geometry = new PlaneGeometry(12.8, 2)
  const material = new MeshBasicMaterial({ map, transparent: true, depthWrite: false, toneMapped: true })
  const brand = new Mesh(geometry, material)
  brand.name = 'MallVerse illuminated wordmark'
  brand.position.set(0, exteriorLayout.canopy.underside + 0.80, exteriorLayout.canopy.z[1] + 0.02)
  surfaces.zone.add(brand)
  const surroundings = buildSurroundings()
  surfaces.zone.add(surroundings.group)
  const releaseMaps = surfaces.loadMaps(anisotropy, invalidate)
  const vegetation = mountExteriorVegetation(surfaces.zone, beds, boundaries.camera, () => {
    refreshShadows()
    invalidate()
    options.onVegetationReady?.()
  })
  return {
    zone: surfaces.zone,
    doors,
    boundaries,
    outdoorGroups: [surroundings.group, vegetation.group] as const,
    dispose() {
      doors.dispose()
      surroundings.dispose()
      vegetation.dispose()
      releaseMaps()
      surfaces.dispose()
      geometry.dispose()
      material.dispose()
      map.dispose()
    },
  }
}
