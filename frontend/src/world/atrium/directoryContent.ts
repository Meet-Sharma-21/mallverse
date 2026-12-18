import { CanvasTexture, LinearFilter, LinearMipmapLinearFilter, SRGBColorSpace } from 'three'
import {
  atriumDirectoryKiosks, atriumDirectoryStores, atriumFountainFootprint, atriumLayout, transport,
  type DirectoryFloorCode, type DirectoryKioskPlacement,
} from './layout'

export type AdCampaignSpec = {
  id: string
  storeName: string
  headline: string
  tagline: string
  statusFooter: string
  palette: { bgTop: string; bgBottom: string; accent: string; glow: string }
  motif: 'electronics' | 'jewellery' | 'fashion' | 'automotive' | 'horology' | 'footwear' | 'gourmet' | 'dining'
}

export const atriumAdCampaigns: readonly AdCampaignSpec[] = [
  {
    id: 'nextech',
    storeName: 'NEXTECH',
    headline: 'AETHER AUDIO & COMPUTE',
    tagline: 'Flagship acoustic & personal computing prototypes.',
    statusFooter: 'INTERACTIVE SHOWROOM TAB · ATRIUM PORTAL PLANNED',
    palette: { bgTop: '#101419', bgBottom: '#1f2630', accent: '#d8ba84', glow: '#4e6f94' },
    motif: 'electronics',
  },
  {
    id: 'lumen-jewels',
    storeName: 'LUMEN JEWELS',
    headline: 'SOLSTICE FACETS IN GOLD',
    tagline: 'Architectural cuts in champagne platinum.',
    statusFooter: 'OPENING SOON · LEVEL G NORTH',
    palette: { bgTop: '#141110', bgBottom: '#2b221c', accent: '#ead09e', glow: '#b88c52' },
    motif: 'jewellery',
  },
  {
    id: 'aurel-atelier',
    storeName: 'AUREL ATELIER',
    headline: 'AUTOMNE SILHOUETTE',
    tagline: 'Structured wool & sculptural drape tailoring.',
    statusFooter: 'OPENING SOON · LEVEL G WEST',
    palette: { bgTop: '#241e19', bgBottom: '#3c3127', accent: '#efe4d2', glow: '#a98a67' },
    motif: 'fashion',
  },
  {
    id: 'vector-motor-gallery',
    storeName: 'VECTOR MOTOR GALLERY',
    headline: 'GRAND TOURER EV STUDY',
    tagline: 'Electric aerodynamics in obsidian & bronze.',
    statusFooter: 'OPENING SOON · LEVEL G EAST',
    palette: { bgTop: '#0f1114', bgBottom: '#23262c', accent: '#dfb97e', glow: '#6c7c8e' },
    motif: 'automotive',
  },
  {
    id: 'meridian-time',
    storeName: 'MERIDIAN TIME',
    headline: 'CALIBRE 09 CHRONOGRAPH',
    tagline: 'Precision mechanical horology gallery.',
    statusFooter: 'PLANNED GALLERY · LEVEL 1 WEST',
    palette: { bgTop: '#0e1620', bgBottom: '#1b2938', accent: '#e4c58c', glow: '#426b8c' },
    motif: 'horology',
  },
  {
    id: 'stride-studio',
    storeName: 'STRIDE STUDIO',
    headline: 'AEROFORM SUEDE & CARBON',
    tagline: 'Hand-lasted contemporary architectural footwear.',
    statusFooter: 'PLANNED BOUTIQUE · LEVEL 1 EAST',
    palette: { bgTop: '#1c1816', bgBottom: '#322923', accent: '#e2c496', glow: '#9d764e' },
    motif: 'footwear',
  },
  {
    id: 'harvest-hall',
    storeName: 'HARVEST HALL',
    headline: 'ARTISANAL ROASTERY & PANTRY',
    tagline: 'Curated dry goods, botanicals & espresso.',
    statusFooter: 'OPENING SOON · LEVEL G EAST',
    palette: { bgTop: '#171c16', bgBottom: '#273124', accent: '#dfca9c', glow: '#758b60' },
    motif: 'gourmet',
  },
  {
    id: 'saffron-table',
    storeName: 'SAFFRON TABLE',
    headline: 'SKYLINE CULINARY TERRACE',
    tagline: 'Warm botanical dining overlooking the atrium.',
    statusFooter: 'PLANNED DINING HALL · LEVEL 3',
    palette: { bgTop: '#241411', bgBottom: '#42231b', accent: '#f0cf95', glow: '#b8633d' },
    motif: 'dining',
  },
] as const

const floorTitles: Record<DirectoryFloorCode, string> = {
  G: 'LEVEL G · ARRIVAL & COURTYARD',
  L1: 'LEVEL 1 · STYLE & HOROLOGY',
  L2: 'LEVEL 2 · DESIGN & TECHNOLOGY',
  L3: 'LEVEL 3 · DINING & LIVING',
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, r)
}

function renderDirectoryPanel(
  ctx: CanvasRenderingContext2D,
  kiosk: DirectoryKioskPlacement,
  ox: number,
  panelW: number,
  panelH: number,
  connectedNexTech: boolean,
) {
  ctx.save()
  ctx.translate(ox, 0)

  // Deep architectural bronze-slate glass screen gradient
  const bg = ctx.createLinearGradient(0, 0, 0, panelH)
  bg.addColorStop(0, '#121110')
  bg.addColorStop(0.5, '#191715')
  bg.addColorStop(1, '#11100f')
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, panelW, panelH)

  // Subtle champagne inner border frame
  ctx.strokeStyle = 'rgba(218, 184, 126, 0.34)'
  ctx.lineWidth = 2
  ctx.strokeRect(14, 14, panelW - 28, panelH - 28)

  // Header brand crest & active floor identification
  ctx.fillStyle = '#e7c892'
  ctx.font = '600 17px Georgia, serif'
  ctx.textAlign = 'left'
  ctx.fillText('MALLVERSE', 28, 46)

  ctx.fillStyle = 'rgba(235, 224, 206, 0.68)'
  ctx.font = '500 10px system-ui, sans-serif'
  ctx.textAlign = 'right'
  ctx.fillText('ARCHITECTURAL DIRECTORY', panelW - 28, 46)

  ctx.strokeStyle = 'rgba(218, 184, 126, 0.25)'
  ctx.beginPath()
  ctx.moveTo(28, 60)
  ctx.lineTo(panelW - 28, 60)
  ctx.stroke()

  ctx.fillStyle = '#f6efe4'
  ctx.font = '600 22px system-ui, sans-serif'
  ctx.textAlign = 'left'
  ctx.fillText(floorTitles[kiosk.floorCode], 28, 90)

  ctx.fillStyle = '#cbb389'
  ctx.font = '500 12px system-ui, sans-serif'
  ctx.fillText(`Location: ${kiosk.zoneTitle}  ·  North is Up`, 28, 110)

  // Schematic 120 x 90 m Floor Plan Map Box
  const mapX0 = 28
  const mapY0 = 128
  const mapW = panelW - 56 // 456 px
  const mapH = 342 // exact 120:90 (4:3) aspect ratio!
  ctx.fillStyle = '#141312'
  drawRoundedRect(ctx, mapX0, mapY0, mapW, mapH, 10)
  ctx.fill()
  ctx.strokeStyle = 'rgba(218, 184, 126, 0.28)'
  ctx.lineWidth = 1.5
  ctx.stroke()

  const toMapX = (wx: number) => mapX0 + ((wx - atriumLayout.building.x[0]) / 120) * mapW
  const toMapY = (wz: number) => mapY0 + ((wz - atriumLayout.building.z[0]) / 90) * mapH

  // Concourse walkable slab envelope ([-30..30] x [-27..27])
  const concX = toMapX(-30)
  const concY = toMapY(-27)
  const concW = toMapX(30) - concX
  const concH = toMapY(27) - concY
  ctx.fillStyle = '#2d2823'
  ctx.fillRect(concX, concY, concW, concH)

  // South arrival corridor on Ground Floor
  if (kiosk.floorCode === 'G') {
    const arrX = toMapX(-12)
    const arrY = toMapY(27)
    const arrW = toMapX(12) - arrX
    const arrH = toMapY(40) - arrY
    ctx.fillStyle = '#2d2823'
    ctx.fillRect(arrX, arrY, arrW, arrH)
    ctx.fillStyle = 'rgba(232, 210, 175, 0.55)'
    ctx.font = '600 9px system-ui, sans-serif'
    ctx.textAlign = 'center'
    ctx.fillText('ARRIVAL ENTRANCE', toMapX(0), toMapY(34.5))
  }

  // Stores on this level
  const levelStores = atriumDirectoryStores.filter(store => store.level === kiosk.floorCode).map(store =>
    connectedNexTech && store.id === 'nextech'
      ? { ...store, status: 'walk-in' as const, statusLabel: 'Enter from West Concourse' } : store,
  )
  for (const store of levelStores) {
    const sx = toMapX(store.boundsX[0])
    const sy = toMapY(store.boundsZ[0])
    const sw = toMapX(store.boundsX[1]) - sx
    const sh = toMapY(store.boundsZ[1]) - sy
    if (store.status === 'showroom-preview' || store.status === 'walk-in') {
      ctx.fillStyle = 'rgba(78, 128, 152, 0.28)'
      ctx.strokeStyle = 'rgba(138, 198, 224, 0.72)'
    } else if (store.status === 'coming-soon') {
      ctx.fillStyle = 'rgba(165, 134, 90, 0.22)'
      ctx.strokeStyle = 'rgba(218, 184, 126, 0.45)'
    } else {
      ctx.fillStyle = 'rgba(105, 98, 90, 0.18)'
      ctx.strokeStyle = 'rgba(165, 155, 140, 0.35)'
    }
    ctx.lineWidth = 1.2
    ctx.fillRect(sx + 1, sy + 1, sw - 2, sh - 2)
    ctx.strokeRect(sx + 1, sy + 1, sw - 2, sh - 2)

    ctx.fillStyle = '#eee5d8'
    ctx.font = '600 9.5px system-ui, sans-serif'
    ctx.textAlign = 'center'
    ctx.fillText(store.name.toUpperCase(), sx + sw / 2, sy + sh / 2 - 2, sw - 8)
    ctx.fillStyle = 'rgba(215, 198, 170, 0.72)'
    ctx.font = '500 8px system-ui, sans-serif'
    const tag = store.status === 'walk-in' ? 'WALK IN' : store.status === 'showroom-preview' ? 'SHOWROOM TAB' : store.status === 'coming-soon' ? 'COMING SOON' : 'PLANNED'
    ctx.fillText(tag, sx + sw / 2, sy + sh / 2 + 10, sw - 8)
  }

  // Transport cores & escalator bays explicitly marked as Planned / Closed
  ctx.setLineDash([4, 3])
  for (const core of transport.cores) {
    const cx = toMapX(core.x[0]), cy = toMapY(core.z[0])
    const cw = toMapX(core.x[1]) - cx, ch = toMapY(core.z[1]) - cy
    ctx.fillStyle = 'rgba(52, 48, 45, 0.85)'
    ctx.fillRect(cx, cy, cw, ch)
    ctx.strokeStyle = 'rgba(200, 170, 120, 0.38)'
    ctx.strokeRect(cx, cy, cw, ch)
    ctx.fillStyle = 'rgba(212, 192, 160, 0.72)'
    ctx.font = '600 8px system-ui, sans-serif'
    ctx.textAlign = 'center'
    ctx.fillText('LIFTS/STAIR', cx + cw / 2, cy + ch / 2 - 3)
    ctx.fillText('(PLANNED)', cx + cw / 2, cy + ch / 2 + 7)
  }
  for (const esc of transport.escalators) {
    const ex = toMapX(esc.x[0]), ey = toMapY(esc.z[0])
    const ew = toMapX(esc.x[1]) - ex, eh = toMapY(esc.z[1]) - ey
    ctx.fillStyle = 'rgba(40, 36, 33, 0.82)'
    ctx.fillRect(ex, ey, ew, eh)
    ctx.strokeStyle = 'rgba(200, 170, 120, 0.32)'
    ctx.strokeRect(ex, ey, ew, eh)
  }
  ctx.setLineDash([])

  // Distinguish Ground walkable courtyard & medallion from Upper-Floor Open Atrium Void!
  const openX = toMapX(atriumLayout.opening.x[0])
  const openY = toMapY(atriumLayout.opening.z[0])
  const openW = toMapX(atriumLayout.opening.x[1]) - openX
  const openH = toMapY(atriumLayout.opening.z[1]) - openY

  if (kiosk.floorCode === 'G') {
    ctx.fillStyle = '#38322c'
    ctx.fillRect(openX, openY, openW, openH)
    // Medallion & Fountain rings scaled from physical atrium coordinates
    const cx = toMapX(0), cy = toMapY(0)
    const scaleX = mapW / 120
    ctx.strokeStyle = 'rgba(205, 168, 112, 0.45)'
    ctx.lineWidth = 1.4
    ctx.beginPath()
    ctx.arc(cx, cy, 10.27 * scaleX, 0, Math.PI * 2)
    ctx.stroke()

    ctx.fillStyle = 'rgba(130, 178, 198, 0.25)'
    ctx.strokeStyle = 'rgba(218, 184, 126, 0.72)'
    ctx.beginPath()
    ctx.arc(cx, cy, atriumFountainFootprint.outerRadius * scaleX, 0, Math.PI * 2)
    ctx.fill()
    ctx.stroke()

    ctx.fillStyle = '#e7d5b5'
    ctx.font = '600 8.5px system-ui, sans-serif'
    ctx.textAlign = 'center'
    ctx.fillText('FOUNTAIN', cx, cy + 3)
  } else {
    // Upper levels: unmistakable hatched open void inside balustrade
    ctx.save()
    ctx.beginPath()
    ctx.rect(openX, openY, openW, openH)
    ctx.clip()
    ctx.fillStyle = '#100f0e'
    ctx.fillRect(openX, openY, openW, openH)
    ctx.strokeStyle = 'rgba(185, 162, 126, 0.16)'
    ctx.lineWidth = 1
    for (let d = -openH; d < openW + openH; d += 12) {
      ctx.beginPath()
      ctx.moveTo(openX + d, openY)
      ctx.lineTo(openX + d - openH, openY + openH)
      ctx.stroke()
    }
    ctx.restore()
    ctx.strokeStyle = 'rgba(218, 184, 126, 0.55)'
    ctx.setLineDash([4, 3])
    ctx.strokeRect(openX, openY, openW, openH)
    ctx.setLineDash([])
    ctx.fillStyle = 'rgba(220, 198, 162, 0.75)'
    ctx.font = '600 10px system-ui, sans-serif'
    ctx.textAlign = 'center'
    ctx.fillText('OPEN ATRIUM VOID BELOW', toMapX(0), toMapY(0) - 3)
    ctx.font = '500 8.5px system-ui, sans-serif'
    ctx.fillStyle = 'rgba(190, 174, 150, 0.6)'
    ctx.fillText('(BALUSTRADE PERIMETER)', toMapX(0), toMapY(0) + 11)
  }

  // Dynamic YOU ARE HERE beacon calculated strictly from physical kiosk center [X, Z] & yaw
  const kx = toMapX(kiosk.center[0])
  const ky = toMapY(kiosk.center[2])
  const dirX = Math.sin(kiosk.yaw)
  const dirY = Math.cos(kiosk.yaw)
  const headingAng = Math.atan2(dirY, dirX)

  // Directional viewer cone
  ctx.fillStyle = 'rgba(242, 196, 108, 0.28)'
  ctx.beginPath()
  ctx.moveTo(kx, ky)
  ctx.arc(kx, ky, 20, headingAng - 0.42, headingAng + 0.42)
  ctx.closePath()
  ctx.fill()

  ctx.strokeStyle = '#f5ce7e'
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.arc(kx, ky, 10.5, 0, Math.PI * 2)
  ctx.stroke()

  ctx.fillStyle = '#f7ca6e'
  ctx.beginPath()
  ctx.arc(kx, ky, 5.2, 0, Math.PI * 2)
  ctx.fill()

  const labelLeft = kiosk.center[0] > 6
  const pillW = 92
  const pillX = labelLeft ? kx - pillW - 14 : kx + 14
  const pillY = Math.max(mapY0 + 6, Math.min(mapY0 + mapH - 24, ky - 10))
  ctx.fillStyle = '#f0c774'
  drawRoundedRect(ctx, pillX, pillY, pillW, 20, 4)
  ctx.fill()
  ctx.fillStyle = '#15120e'
  ctx.font = '700 10px system-ui, sans-serif'
  ctx.textAlign = 'center'
  ctx.fillText('YOU ARE HERE', pillX + pillW / 2, pillY + 13.5)

  // Active Floor Directory Listing
  const listY0 = 492
  ctx.fillStyle = '#e7c892'
  ctx.font = '600 12px system-ui, sans-serif'
  ctx.textAlign = 'left'
  ctx.fillText(`DESTINATIONS ON ${kiosk.floorCode}`, 28, listY0)

  let rowY = listY0 + 18
  for (const store of levelStores) {
    ctx.fillStyle = 'rgba(255, 248, 238, 0.04)'
    drawRoundedRect(ctx, 28, rowY, panelW - 56, 56, 7)
    ctx.fill()
    ctx.strokeStyle = 'rgba(218, 184, 126, 0.16)'
    ctx.lineWidth = 1
    ctx.stroke()

    ctx.fillStyle = '#f5efe6'
    ctx.font = '600 15px system-ui, sans-serif'
    ctx.textAlign = 'left'
    ctx.fillText(store.name, 42, rowY + 23)

    const wing = store.faces === 'east'
      ? `West Concourse (${store.entrance[1] < 0 ? 'North' : 'South'})`
      : store.faces === 'west'
        ? `East Concourse (${store.entrance[1] < 0 ? 'North' : 'South'})`
        : 'North Center'
    ctx.fillStyle = '#b9ad9b'
    ctx.font = '500 11.5px system-ui, sans-serif'
    ctx.fillText(`${store.category} · ${wing}`, 42, rowY + 42)

    // Truthful status pill
    const badgeW = 148
    const badgeX = panelW - 42 - badgeW
    if (store.status === 'showroom-preview' || store.status === 'walk-in') {
      ctx.fillStyle = 'rgba(72, 134, 160, 0.24)'
      ctx.strokeStyle = 'rgba(130, 198, 224, 0.58)'
    } else if (store.status === 'coming-soon') {
      ctx.fillStyle = 'rgba(178, 145, 92, 0.18)'
      ctx.strokeStyle = 'rgba(222, 188, 128, 0.45)'
    } else {
      ctx.fillStyle = 'rgba(110, 102, 92, 0.20)'
      ctx.strokeStyle = 'rgba(165, 152, 136, 0.35)'
    }
    drawRoundedRect(ctx, badgeX, rowY + 15, badgeW, 25, 5)
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = store.status === 'showroom-preview' || store.status === 'walk-in' ? '#bfe6f7' : '#e8d8be'
    ctx.font = '600 10px system-ui, sans-serif'
    ctx.textAlign = 'center'
    ctx.fillText(store.statusLabel, badgeX + badgeW / 2, rowY + 31, badgeW - 10)

    rowY += 66
  }

  // Multi-Level Summary Footer (L0..L3) & Core Clarification Notice
  const footY = 850
  ctx.fillStyle = 'rgba(218, 184, 126, 0.10)'
  drawRoundedRect(ctx, 28, footY, panelW - 56, 134, 8)
  ctx.fill()
  ctx.strokeStyle = 'rgba(218, 184, 126, 0.24)'
  ctx.stroke()

  ctx.fillStyle = '#e7c892'
  ctx.font = '600 11px system-ui, sans-serif'
  ctx.textAlign = 'left'
  ctx.fillText('MALL LEVEL GUIDE & VERTICAL ACCESS', 42, footY + 24)

  const summaryRows = [
    ['G', 'Arrival & Courtyard · NexTech Showroom via App Tab · 4 Anchors Soon'],
    ['L1', 'Style & Horology · Watches, Jewellery, Fashion & Footwear (Planned)'],
    ['L2', 'Design & Tech · Gaming, Electronics, Furniture & Fashion (Planned)'],
    ['L3', 'Dining & Living · Culinary Hall, South Terrace & Furniture (Planned)'],
  ] as const
  summaryRows.forEach(([lvl, desc], idx) => {
    const sy = footY + 46 + idx * 17
    const active = lvl === kiosk.floorCode
    ctx.fillStyle = active ? '#f0c774' : '#9c9283'
    ctx.font = active ? '700 10.5px system-ui, sans-serif' : '600 10.5px system-ui, sans-serif'
    ctx.fillText(lvl, 42, sy)
    ctx.fillStyle = active ? '#f5efe6' : '#c2b8a8'
    ctx.font = active ? '600 10.5px system-ui, sans-serif' : '400 10.5px system-ui, sans-serif'
    ctx.fillText(desc, 68, sy, panelW - 122)
  })

  ctx.fillStyle = '#b9a381'
  ctx.font = '500 9.5px system-ui, sans-serif'
  ctx.fillText('Notice: Escalators & lifts reserved/planned — upper decks & shops currently visual shells.', 42, footY + 120, panelW - 84)

  ctx.restore()
}

function drawCampaignIllustration(
  ctx: CanvasRenderingContext2D,
  motif: AdCampaignSpec['motif'],
  w: number,
  h: number,
  accent: string,
  glow: string,
) {
  const cx = w * 0.5
  const cy = h * 0.44
  ctx.save()

  // Studio rim halo backdrop
  const halo = ctx.createRadialGradient(cx, cy, 12, cx, cy, w * 0.44)
  halo.addColorStop(0, glow)
  halo.addColorStop(0.6, 'rgba(30,28,26,0.22)')
  halo.addColorStop(1, 'rgba(0,0,0,0)')
  ctx.fillStyle = halo
  ctx.fillRect(0, h * 0.14, w, h * 0.6)

  // Architectural framing arch behind product composition
  ctx.strokeStyle = 'rgba(235, 208, 162, 0.28)'
  ctx.lineWidth = 1.5
  ctx.beginPath()
  ctx.arc(cx, cy - 30, w * 0.28, Math.PI, 0)
  ctx.lineTo(cx + w * 0.28, cy + 125)
  ctx.lineTo(cx - w * 0.28, cy + 125)
  ctx.closePath()
  ctx.stroke()

  if (motif === 'electronics') {
    // Sleek sculpted metallic over-ear studio headphones + slim monolith phone separated cleanly
    const hx = cx - 40
    ctx.strokeStyle = accent
    ctx.lineWidth = 10
    ctx.beginPath()
    ctx.arc(hx, cy - 16, 56, Math.PI * 1.05, Math.PI * 1.95)
    ctx.stroke()
    ctx.fillStyle = '#d4d8dd'
    for (const side of [-1, 1]) {
      drawRoundedRect(ctx, hx + side * 53 - 11, cy - 18, 22, 48, 11)
      ctx.fill()
      ctx.fillStyle = '#2a3038'
      drawRoundedRect(ctx, hx + side * 53 - 6, cy - 11, 12, 34, 6)
      ctx.fill()
      ctx.fillStyle = '#d4d8dd'
    }
    // Sleek brushed smartphone upright alongside
    ctx.fillStyle = '#1b2028'
    ctx.strokeStyle = '#d7be90'
    ctx.lineWidth = 2.5
    drawRoundedRect(ctx, cx + 44, cy - 46, 54, 112, 10)
    ctx.fill(); ctx.stroke()
    const scr = ctx.createLinearGradient(cx + 48, cy - 40, cx + 94, cy + 64)
    scr.addColorStop(0, '#44688e'); scr.addColorStop(0.5, '#192330'); scr.addColorStop(1, '#31455c')
    ctx.fillStyle = scr
    drawRoundedRect(ctx, cx + 49, cy - 40, 44, 100, 7)
    ctx.fill()
  } else if (motif === 'jewellery') {
    // Faceted emerald-cut diamond & gold cathedral ring silhouette
    const pts: [number, number][] = [[0, -108], [62, -62], [78, 0], [46, 78], [0, 105], [-46, 78], [-78, 0], [-62, -62]]
    const facet = ctx.createLinearGradient(cx - 70, cy - 95, cx + 70, cy + 95)
    facet.addColorStop(0, '#fff4dc'); facet.addColorStop(0.45, '#d7b57c'); facet.addColorStop(1, '#6f5331')
    ctx.fillStyle = facet
    ctx.beginPath()
    pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(cx + x, cy + y) : ctx.lineTo(cx + x, cy + y)))
    ctx.closePath(); ctx.fill()
    ctx.strokeStyle = 'rgba(255, 246, 224, 0.72)'
    ctx.lineWidth = 1.4
    for (const [x, y] of pts) {
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + x, cy + y); ctx.stroke()
    }
    ctx.fillStyle = 'rgba(255, 248, 232, 0.35)'
    ctx.beginPath()
    pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(cx + x * 0.45, cy + y * 0.45) : ctx.lineTo(cx + x * 0.45, cy + y * 0.45)))
    ctx.closePath(); ctx.fill()
  } else if (motif === 'fashion') {
    // Architectural luxury couture belted coat silhouette with crisp geometric collar folds
    const coat = ctx.createLinearGradient(cx - 55, cy - 105, cx + 65, cy + 115)
    coat.addColorStop(0, '#e9dcc8'); coat.addColorStop(0.5, '#cbb697'); coat.addColorStop(1, '#695742')
    ctx.fillStyle = coat
    ctx.beginPath()
    ctx.moveTo(cx - 24, cy - 104)
    ctx.lineTo(cx + 24, cy - 104)
    ctx.lineTo(cx + 58, cy - 72)
    ctx.lineTo(cx + 72, cy + 114)
    ctx.lineTo(cx - 72, cy + 114)
    ctx.lineTo(cx - 58, cy - 72)
    ctx.closePath(); ctx.fill()
    // Tailored lapels & waist sash
    ctx.fillStyle = '#33281e'
    ctx.beginPath()
    ctx.moveTo(cx - 22, cy - 104); ctx.lineTo(cx, cy - 28); ctx.lineTo(cx + 22, cy - 104); ctx.closePath(); ctx.fill()
    ctx.fillRect(cx - 46, cy - 8, 92, 9)
  } else if (motif === 'automotive') {
    // Sculpted aerodynamic fastback coupe side profile on studio turntable plinth
    const body = ctx.createLinearGradient(cx - 125, cy, cx + 125, cy + 50)
    body.addColorStop(0, '#5a626d'); body.addColorStop(0.45, '#e8dcc8'); body.addColorStop(1, '#323840')
    ctx.fillStyle = body
    ctx.beginPath()
    ctx.moveTo(cx - 124, cy + 38)
    ctx.quadraticCurveTo(cx - 118, cy + 6, cx - 52, cy - 2)
    ctx.quadraticCurveTo(cx - 12, cy - 42, cx + 44, cy - 36)
    ctx.quadraticCurveTo(cx + 96, cy - 22, cx + 124, cy + 20)
    ctx.lineTo(cx + 120, cy + 44)
    ctx.lineTo(cx - 120, cy + 44)
    ctx.closePath(); ctx.fill()
    // Cabin glass greenhouse & champagne wheels
    ctx.fillStyle = '#121519'
    ctx.beginPath()
    ctx.moveTo(cx - 42, cy - 2); ctx.quadraticCurveTo(cx - 4, cy - 32, cx + 42, cy - 28)
    ctx.lineTo(cx + 76, cy - 2); ctx.closePath(); ctx.fill()
    for (const wx of [cx - 72, cx + 72]) {
      ctx.fillStyle = '#111214'; ctx.beginPath(); ctx.arc(wx, cy + 42, 24, 0, Math.PI * 2); ctx.fill()
      ctx.strokeStyle = accent; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(wx, cy + 42, 16, 0, Math.PI * 2); ctx.stroke()
    }
    // Signature LED horizon blade
    ctx.strokeStyle = '#ffefce'; ctx.lineWidth = 2.5
    ctx.beginPath(); ctx.moveTo(cx - 120, cy + 20); ctx.lineTo(cx - 88, cy + 16); ctx.stroke()
  } else if (motif === 'horology') {
    // Detailed luxury chronograph watch face
    const bezel = ctx.createLinearGradient(cx - 88, cy - 88, cx + 88, cy + 88)
    bezel.addColorStop(0, '#f2ddb2'); bezel.addColorStop(0.5, '#b68d52'); bezel.addColorStop(1, '#f4e0b8')
    ctx.fillStyle = bezel
    ctx.beginPath(); ctx.arc(cx, cy, 86, 0, Math.PI * 2); ctx.fill()
    const dial = ctx.createRadialGradient(cx, cy, 4, cx, cy, 74)
    dial.addColorStop(0, '#1e354d'); dial.addColorStop(1, '#0c1520')
    ctx.fillStyle = dial
    ctx.beginPath(); ctx.arc(cx, cy, 72, 0, Math.PI * 2); ctx.fill()
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2
      ctx.strokeStyle = accent; ctx.lineWidth = i % 3 === 0 ? 3.5 : 1.8
      ctx.beginPath()
      ctx.moveTo(cx + Math.sin(a) * 56, cy - Math.cos(a) * 56)
      ctx.lineTo(cx + Math.sin(a) * 66, cy - Math.cos(a) * 66)
      ctx.stroke()
    }
    // Watch strap lugs & hands at 10:10
    ctx.fillStyle = '#5c3c24'
    ctx.fillRect(cx - 32, cy - 118, 64, 34); ctx.fillRect(cx - 32, cy + 84, 64, 34)
    ctx.strokeStyle = '#fff3d6'; ctx.lineWidth = 4
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx - 32, cy - 22); ctx.stroke()
    ctx.lineWidth = 3
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + 38, cy - 26); ctx.stroke()
  } else if (motif === 'footwear') {
    // Sculptural sneaker profile with suede quarter panel & sculpted sole
    const upper = ctx.createLinearGradient(cx - 95, cy - 50, cx + 95, cy + 50)
    upper.addColorStop(0, '#ebdcc4'); upper.addColorStop(1, '#9d7c58')
    ctx.fillStyle = upper
    ctx.beginPath()
    ctx.moveTo(cx - 96, cy + 28)
    ctx.lineTo(cx - 88, cy - 36)
    ctx.quadraticCurveTo(cx - 36, cy - 20, cx - 10, cy - 56)
    ctx.quadraticCurveTo(cx + 42, cy - 26, cx + 98, cy + 12)
    ctx.quadraticCurveTo(cx + 106, cy + 32, cx + 86, cy + 34)
    ctx.lineTo(cx - 96, cy + 34)
    ctx.closePath(); ctx.fill()
    ctx.fillStyle = '#f2eadc'
    ctx.beginPath()
    ctx.moveTo(cx - 100, cy + 32); ctx.lineTo(cx + 98, cy + 32)
    ctx.quadraticCurveTo(cx + 102, cy + 56, cx + 76, cy + 56)
    ctx.lineTo(cx - 96, cy + 52); ctx.closePath(); ctx.fill()
    ctx.strokeStyle = '#483424'; ctx.lineWidth = 3
    ctx.beginPath(); ctx.moveTo(cx - 56, cy + 6); ctx.lineTo(cx + 28, cy + 16); ctx.stroke()
  } else if (motif === 'gourmet') {
    // Fluted artisanal ceramic vessel + botanical olive leaf sprig
    const pot = ctx.createLinearGradient(cx - 54, cy - 20, cx + 54, cy + 95)
    pot.addColorStop(0, '#e8dcc8'); pot.addColorStop(1, '#6f6250')
    ctx.fillStyle = pot
    ctx.beginPath()
    ctx.moveTo(cx - 26, cy - 18); ctx.lineTo(cx + 26, cy - 18)
    ctx.quadraticCurveTo(cx + 62, cy + 36, cx + 38, cy + 94)
    ctx.lineTo(cx - 38, cy + 94)
    ctx.quadraticCurveTo(cx - 62, cy + 36, cx - 26, cy - 18)
    ctx.closePath(); ctx.fill()
    // Olive botanical stems rising out of ceramic vessel
    ctx.strokeStyle = '#8fa478'; ctx.lineWidth = 2.5
    ctx.beginPath(); ctx.moveTo(cx, cy - 18); ctx.quadraticCurveTo(cx - 22, cy - 72, cx - 36, cy - 104); ctx.stroke()
    ctx.beginPath(); ctx.moveTo(cx, cy - 18); ctx.quadraticCurveTo(cx + 24, cy - 68, cx + 32, cy - 96); ctx.stroke()
    ctx.fillStyle = '#9bb282'
    for (const [lx, ly, ang] of [[-22, -58, -0.5], [-34, -88, -0.8], [22, -56, 0.5], [30, -82, 0.7]]) {
      ctx.beginPath(); ctx.ellipse(cx + lx, cy + ly, 14, 6, ang, 0, Math.PI * 2); ctx.fill()
    }
  } else {
    // Saffron Table luxury dining glass carafe + warm amber candlelight chalice
    const carafe = ctx.createLinearGradient(cx - 42, cy - 85, cx + 42, cy + 95)
    carafe.addColorStop(0, 'rgba(244, 212, 152, 0.78)'); carafe.addColorStop(1, 'rgba(165, 92, 46, 0.52)')
    ctx.fillStyle = carafe
    ctx.beginPath()
    ctx.moveTo(cx - 14, cy - 82); ctx.lineTo(cx + 14, cy - 82)
    ctx.quadraticCurveTo(cx + 46, cy + 28, cx + 34, cy + 90)
    ctx.lineTo(cx - 34, cy + 90)
    ctx.quadraticCurveTo(cx - 46, cy + 28, cx - 14, cy - 82)
    ctx.closePath(); ctx.fill()
    ctx.strokeStyle = 'rgba(255, 232, 188, 0.65)'; ctx.lineWidth = 2; ctx.stroke()
    // Glowing candle votive alongside
    const flame = ctx.createRadialGradient(cx + 58, cy + 36, 2, cx + 58, cy + 36, 26)
    flame.addColorStop(0, '#fff4cf'); flame.addColorStop(0.5, 'rgba(240, 174, 92, 0.45)'); flame.addColorStop(1, 'rgba(0,0,0,0)')
    ctx.fillStyle = flame; ctx.beginPath(); ctx.arc(cx + 58, cy + 36, 26, 0, Math.PI * 2); ctx.fill()
    ctx.fillStyle = 'rgba(235, 200, 148, 0.55)'
    ctx.fillRect(cx + 44, cy + 44, 28, 46)
  }

  ctx.restore()
}

function renderAdPanel(
  ctx: CanvasRenderingContext2D,
  ad: AdCampaignSpec,
  ox: number,
  panelW: number,
  panelH: number,
) {
  ctx.save()
  ctx.translate(ox, 0)

  const bg = ctx.createLinearGradient(0, 0, 0, panelH)
  bg.addColorStop(0, ad.palette.bgTop)
  bg.addColorStop(0.58, ad.palette.bgBottom)
  bg.addColorStop(1, ad.palette.bgTop)
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, panelW, panelH)

  ctx.strokeStyle = 'rgba(224, 194, 140, 0.36)'
  ctx.lineWidth = 2
  ctx.strokeRect(14, 14, panelW - 28, panelH - 28)

  // MallVerse house masthead + Store identity
  ctx.fillStyle = 'rgba(238, 224, 198, 0.72)'
  ctx.font = '500 10px system-ui, sans-serif'
  ctx.textAlign = 'center'
  ctx.fillText('MALLVERSE  CURATED  COLLECTION', panelW / 2, 48)

  ctx.fillStyle = ad.palette.accent
  ctx.font = '600 22px Georgia, serif'
  ctx.fillText(ad.storeName, panelW / 2, 82)

  // Center illustration composition
  drawCampaignIllustration(ctx, ad.motif, panelW, panelH, ad.palette.accent, ad.palette.glow)

  // Editorial typography block at bottom third
  ctx.fillStyle = '#f8f2e8'
  ctx.font = '600 20px Georgia, serif'
  ctx.textAlign = 'center'
  ctx.fillText(ad.headline, panelW / 2, panelH - 134, panelW - 54)

  ctx.fillStyle = '#cfc3b0'
  ctx.font = '400 12.5px system-ui, sans-serif'
  ctx.fillText(ad.tagline, panelW / 2, panelH - 104, panelW - 56)

  ctx.strokeStyle = 'rgba(224, 194, 140, 0.30)'
  ctx.beginPath()
  ctx.moveTo(46, panelH - 74)
  ctx.lineTo(panelW - 46, panelH - 74)
  ctx.stroke()

  ctx.fillStyle = ad.palette.accent
  ctx.font = '600 9.5px system-ui, sans-serif'
  ctx.fillText(ad.statusFooter, panelW / 2, panelH - 46, panelW - 48)

  ctx.restore()
}

function makeAtlasTexture(width: number, height: number, name: string, draw: (ctx: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (ctx) draw(ctx)
  const tex = new CanvasTexture(canvas)
  tex.name = name
  tex.colorSpace = SRGBColorSpace
  tex.minFilter = LinearMipmapLinearFilter
  tex.magFilter = LinearFilter
  tex.generateMipmaps = true
  tex.needsUpdate = true
  return tex
}

export function createDirectoryScreenAtlases(anisotropy: number, connectedNexTech = false) {
  const byFloor = new Map<DirectoryFloorCode, DirectoryKioskPlacement[]>()
  for (const kiosk of atriumDirectoryKiosks) {
    const list = byFloor.get(kiosk.floorCode) ?? []
    list.push(kiosk)
    byFloor.set(kiosk.floorCode, list)
  }

  // 4 x 1024x1024 paired atlases (crisp 512x1024 per directory screen)
  const floorAtlases = new Map<DirectoryFloorCode, { texture: CanvasTexture; slots: Map<string, 0 | 1> }>()
  for (const [floorCode, kiosks] of byFloor) {
    const tex = makeAtlasTexture(1024, 1024, `Directory UI atlas ${floorCode}`, ctx => {
      kiosks.forEach((kiosk, idx) => renderDirectoryPanel(ctx, kiosk, idx * 512, 512, 1024, connectedNexTech))
    })
    tex.anisotropy = anisotropy
    const slots = new Map<string, 0 | 1>()
    kiosks.forEach((k, idx) => slots.set(k.id, idx === 0 ? 0 : 1))
    floorAtlases.set(floorCode, { texture: tex, slots })
  }

  // 4 x 768x768 paired editorial advertising atlases (2 x 384x768 campaigns each)
  const campaignAtlases: { texture: CanvasTexture; pair: readonly [string, string] }[] = []
  for (let i = 0; i < atriumAdCampaigns.length; i += 2) {
    const left = atriumAdCampaigns[i]
    const right = atriumAdCampaigns[i + 1]
    const tex = makeAtlasTexture(768, 768, `Advertising atlas ${i / 2 + 1}`, ctx => {
      renderAdPanel(ctx, left, 0, 384, 768)
      renderAdPanel(ctx, right, 384, 384, 768)
    })
    tex.anisotropy = anisotropy
    campaignAtlases.push({ texture: tex, pair: [left.id, right.id] })
  }

  return { floorAtlases, campaignAtlases }
}
