import {
  BoxGeometry, BufferGeometry, CanvasTexture, CylinderGeometry, Float32BufferAttribute, Group,
  InstancedMesh, LinearFilter, LinearMipmapLinearFilter, Matrix4, Mesh, MeshBasicMaterial,
  MeshStandardMaterial, Quaternion, SRGBColorSpace, Vector3,
} from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import {
  atriumDirectoryStores, atriumDirectionalSigns, atriumFloorIdentificationSigns, atriumLayout, storefronts,
} from './layout'

const names = {
  nextech: 'NexTech',
  'harvest-hall': 'Harvest Hall',
  'aurel-atelier': 'Aurel Atelier',
  'vector-motor-gallery': 'Vector Motor Gallery',
  'lumen-jewels': 'Lumen Jewels',
} as const

function makeSignQuad(
  w: number,
  h: number,
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  worldMat: Matrix4,
) {
  const hw = w * 0.5, hh = h * 0.5
  const pos = new Float32Array([
    -hw, -hh, 0, hw, -hh, 0, hw, hh, 0,
    -hw, -hh, 0, hw, hh, 0, -hw, hh, 0,
  ])
  const uvs = new Float32Array([
    u0, v0, u1, v0, u1, v1,
    u0, v0, u1, v1, u0, v1,
  ])
  const geo = new BufferGeometry()
  geo.setAttribute('position', new Float32BufferAttribute(pos, 3))
  geo.setAttribute('uv', new Float32BufferAttribute(uvs, 2))
  geo.computeVertexNormals()
  geo.applyMatrix4(worldMat)
  return geo
}

function drawAtlasTexture(
  name: string,
  width: number,
  height: number,
  draw: (ctx: CanvasRenderingContext2D) => void,
) {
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

export function createAtriumSigns(anisotropy = 1, connectedNexTech = false) {
  const root = new Group()
  root.name = 'Atrium entrance and storefront lettering'

  const ownedGeos: BufferGeometry[] = []
  const ownedMats: (MeshBasicMaterial | MeshStandardMaterial)[] = []
  const ownedTexs: CanvasTexture[] = []
  const ownedInstanced: InstancedMesh[] = []

  // 1. Preserve ALL approved Ground Floor storefront lettering & MallVerse arrival header verbatim.
  const groundCanvas = document.createElement('canvas')
  groundCanvas.width = 768
  groundCanvas.height = 512
  const context = groundCanvas.getContext('2d')
  if (!context) return null
  const signs: { label: string; x: number; y: number; z: number; normalX: number; width: number }[] = storefronts
    .filter(store => !connectedNexTech || store.id !== 'nextech').map(({ id, entrance, faces, width }) => ({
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
    context.fillText(label, groundCanvas.width / 2, index * rowHeight + rowHeight / 2, groundCanvas.width - 60)
    const v0 = 1 - (index + 1) * rowHeight / groundCanvas.height
    const v1 = 1 - index * rowHeight / groundCanvas.height
    for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 0], [1, 1], [0, 1]]) {
      const distance = (u - 0.5) * width
      const toward = index === signs.length - 1 ? 0 : -0.045
      positions.push(x + (normalX === 0 ? distance : -0.045 * normalX),
        y + (v - 0.5) * 0.61, z + (normalX === 0 ? toward : -distance * normalX))
      uvs.push(u, v ? v1 : v0)
    }
  })
  const groundMap = new CanvasTexture(groundCanvas)
  groundMap.name = 'Ground storefront & arrival signage atlas'
  groundMap.colorSpace = SRGBColorSpace
  const groundGeo = new BufferGeometry()
  groundGeo.setAttribute('position', new Float32BufferAttribute(positions, 3))
  groundGeo.setAttribute('uv', new Float32BufferAttribute(uvs, 2))
  const groundMat = new MeshBasicMaterial({ map: groundMap, transparent: true, depthWrite: false })
  const groundMesh = new Mesh(groundGeo, groundMat)
  groundMesh.name = 'Ground storefront & arrival lettering'
  ownedTexs.push(groundMap); ownedGeos.push(groundGeo); ownedMats.push(groundMat)
  root.add(groundMesh)

  // Shared dark bronze & brushed champagne sign housing materials matching interior metals
  const frameBronzeMat = new MeshStandardMaterial({
    color: '#342c24', roughness: 0.34, metalness: 0.80, envMapIntensity: 1.20,
  })
  const frameChampagneMat = new MeshStandardMaterial({
    color: '#d7b788', roughness: 0.22, metalness: 0.90, envMapIntensity: 1.40,
  })
  ownedMats.push(frameBronzeMat, frameChampagneMat)

  // 2. Upper-Floor 15 Storefront Fascia Signs (shared 1024x1024 atlas: 2 columns x 8 rows of 512x128)
  const upperStores = atriumDirectoryStores.filter(s => s.floorIndex > 0)
  const upperAtlasTex = drawAtlasTexture('Upper-floor storefront signage atlas', 1024, 1024, ctx => {
    upperStores.forEach((store, idx) => {
      const col = idx % 2
      const row = Math.floor(idx / 2)
      const cx = col * 512
      const cy = row * 128

      ctx.fillStyle = '#241e18'
      ctx.fillRect(cx, cy, 512, 128)
      ctx.strokeStyle = 'rgba(218, 184, 126, 0.42)'
      ctx.lineWidth = 2
      ctx.strokeRect(cx + 8, cy + 8, 496, 112)

      ctx.fillStyle = '#f5e8d0'
      ctx.font = '600 34px Georgia, serif'
      ctx.textAlign = 'center'
      ctx.fillText(store.name, cx + 256, cy + 60, 464)

      ctx.fillStyle = '#cfb282'
      ctx.font = '600 16px system-ui, sans-serif'
      ctx.fillText(`${store.category.toUpperCase()}  ·  PLANNED`, cx + 256, cy + 96, 460)
    })
  })
  upperAtlasTex.anisotropy = anisotropy
  ownedTexs.push(upperAtlasTex)

  const upperMat = new MeshStandardMaterial({
    color: '#ffffff',
    map: upperAtlasTex,
    emissive: '#ffffff',
    emissiveMap: upperAtlasTex,
    emissiveIntensity: 0.62,
    roughness: 0.42,
    metalness: 0.14,
  })
  ownedMats.push(upperMat)

  const upperQuads: BufferGeometry[] = []
  const bronzeBoxParts: BufferGeometry[] = []
  const champTrimParts: BufferGeometry[] = []

  for (const [idx, store] of upperStores.entries()) {
    const levelY = atriumLayout.building.levels[store.floorIndex]
    const yaw = store.faces === 'east' ? Math.PI / 2 : store.faces === 'west' ? -Math.PI / 2 : 0
    const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), yaw)
    const normal = new Vector3(0, 0, 1).applyQuaternion(q)
    const cx = store.entrance[0] + (store.faces === 'south' ? 0 : normal.x * 0.03)
    const cz = store.entrance[1] + (store.faces === 'south' ? 0.12 : 0)
    const center = new Vector3(cx, levelY + 3.69, cz)
    const w = store.faces === 'south' ? 3.9 : 3.85
    const h = 0.56

    // Stepped bronze/champagne fascia bezel for both bridge signs and wall-mounted frieze plaques
    const worldMat = new Matrix4().compose(center, q, new Vector3(1, 1, 1))
    const col = idx % 2
    const row = Math.floor(idx / 2)
    const u0 = col * 0.5, u1 = u0 + 0.5
    const v1 = 1 - (row * 128) / 1024, v0 = 1 - ((row + 1) * 128) / 1024

    const depth = store.faces === 'south' ? 0.14 : 0.04
    const panelPos = center.clone().addScaledVector(normal, depth * 0.5 + 0.008)
    upperQuads.push(makeSignQuad(w, h, u0, v0, u1, v1, new Matrix4().compose(panelPos, q, new Vector3(1, 1, 1))))

    const box = new BoxGeometry(w + 0.16, h + 0.08, depth)
    box.applyMatrix4(worldMat)
    bronzeBoxParts.push(box)
    const trim = new BoxGeometry(w + 0.20, 0.034, depth + 0.03)
    trim.translate(0, -(h * 0.5 + 0.042), 0)
    trim.applyMatrix4(worldMat)
    champTrimParts.push(trim)
  }

  const upperGeo = mergeGeometries(upperQuads, false)
  upperQuads.forEach(g => g.dispose())
  ownedGeos.push(upperGeo)
  const upperMesh = new Mesh(upperGeo, upperMat)
  upperMesh.name = 'Upper-floor storefront signs'
  root.add(upperMesh)

  // 3. Level Identification Signs (4) & Directional Wayfinding Blades/Headers (12) on 1 shared 1024x1024 atlas
  // 2 cols x 14 rows? Wait: 4 Floor IDs + 12 front + 10 back = 26 faces -> 2 cols x 14 rows = 28 slots (512x73 px each).
  const dirFaces: { w: number; h: number; title: string; badge?: string; worldMat: Matrix4; isFloor?: boolean }[] = []

  for (const marker of atriumFloorIdentificationSigns) {
    const q = new Quaternion()
    const pos = new Vector3(marker.position[0], marker.position[1], marker.position[2])
    const box = new BoxGeometry(4.4, 0.62, 0.14)
    box.translate(pos.x, pos.y, pos.z)
    bronzeBoxParts.push(box)
    const rim = new BoxGeometry(4.46, 0.04, 0.17)
    rim.translate(pos.x, pos.y - 0.32, pos.z)
    champTrimParts.push(rim)

    dirFaces.push({
      w: 4.3, h: 0.54,
      title: `${marker.title}  ·  ${marker.subtitle}`,
      badge: marker.code,
      isFloor: true,
      worldMat: new Matrix4().compose(new Vector3(pos.x, pos.y, pos.z + 0.075), q, new Vector3(1, 1, 1)),
    })
  }

  const rodGeo = new CylinderGeometry(0.014, 0.014, 1, 6)
  ownedGeos.push(rodGeo)
  const rodMatrices: Matrix4[] = []

  for (const sign of atriumDirectionalSigns) {
    const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), sign.yaw)
    const normal = new Vector3(0, 0, 1).applyQuaternion(q)
    const center = new Vector3(...sign.center)
    const baseMat = new Matrix4().compose(center, q, new Vector3(1, 1, 1))

    const frame = new BoxGeometry(sign.width + 0.12, sign.height + 0.06, 0.10)
    frame.applyMatrix4(baseMat)
    bronzeBoxParts.push(frame)
    const bottomCap = new BoxGeometry(sign.width + 0.16, 0.028, 0.13)
    bottomCap.translate(0, -(sign.height * 0.5 + 0.03), 0)
    bottomCap.applyMatrix4(baseMat)
    champTrimParts.push(bottomCap)

    if (sign.mount === 'ceiling-blade') {
      const soffitY = atriumLayout.building.levels[sign.level] + atriumLayout.ceilingClearance[sign.level]
      const signTopY = center.y + sign.height * 0.5 + 0.03
      const rodH = Math.max(0.2, soffitY - signTopY)
      for (const sx of [-sign.width * 0.36, sign.width * 0.36]) {
        const rodPos = new Vector3(sx, signTopY + rodH * 0.5, 0).applyQuaternion(q).add(new Vector3(center.x, 0, center.z))
        rodMatrices.push(new Matrix4().compose(rodPos, q, new Vector3(1, rodH, 1)))
      }
    }

    const fPos = center.clone().addScaledVector(normal, 0.056)
    dirFaces.push({
      w: sign.width, h: sign.height,
      title: connectedNexTech ? sign.frontText.replace('NexTech (Showroom Tab)', 'NexTech') : sign.frontText,
      worldMat: new Matrix4().compose(fPos, q, new Vector3(1, 1, 1)),
    })

    if (sign.backText) {
      const bPos = center.clone().addScaledVector(normal, -0.056)
      const qBack = q.clone().multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI))
      dirFaces.push({
        w: sign.width, h: sign.height,
        title: sign.backText,
        worldMat: new Matrix4().compose(bPos, qBack, new Vector3(1, 1, 1)),
      })
    }
  }

  const cols = 2
  const rows = 16 // exact 512 x 64 integer pixel cells (eliminates mipmap bleed across rows)
  const cellW = 1024 / cols
  const cellH = 1024 / rows

  const wayfindingTex = drawAtlasTexture('Wayfinding and level signage atlas', 1024, 1024, ctx => {
    dirFaces.forEach((face, idx) => {
      const col = idx % cols
      const row = Math.floor(idx / cols)
      const x = col * cellW
      const y = row * cellH
      ctx.fillStyle = face.isFloor ? '#221c16' : '#1b1815'
      ctx.fillRect(x, y, cellW, cellH)
      ctx.strokeStyle = face.isFloor ? 'rgba(228, 194, 134, 0.55)' : 'rgba(218, 184, 126, 0.34)'
      ctx.lineWidth = 1.5
      ctx.strokeRect(x + 4, y + 4, cellW - 8, cellH - 8)

      if (face.isFloor && face.badge) {
        ctx.fillStyle = '#d9b77c'
        ctx.fillRect(x + 14, y + 10, 58, cellH - 20)
        ctx.fillStyle = '#181410'
        ctx.font = '700 24px Georgia, serif'
        ctx.textAlign = 'center'
        ctx.fillText(face.badge, x + 43, y + cellH * 0.5 + 8)

        ctx.fillStyle = '#f6ead5'
        ctx.font = '600 20px system-ui, sans-serif'
        ctx.textAlign = 'left'
        ctx.fillText(face.title, x + 88, y + cellH * 0.5 + 7, cellW - 104)
      } else {
        ctx.fillStyle = '#f3e7d1'
        ctx.font = '600 17px system-ui, sans-serif'
        ctx.textAlign = 'center'
        ctx.fillText(face.title, x + cellW * 0.5, y + cellH * 0.5 + 6, cellW - 28)
      }
    })
  })
  wayfindingTex.anisotropy = anisotropy
  ownedTexs.push(wayfindingTex)

  const wayfindingMat = new MeshStandardMaterial({
    color: '#ffffff',
    map: wayfindingTex,
    emissive: '#ffffff',
    emissiveMap: wayfindingTex,
    emissiveIntensity: 0.65,
    roughness: 0.40,
    metalness: 0.12,
  })
  ownedMats.push(wayfindingMat)

  const dirQuads = dirFaces.map((face, idx) => {
    const col = idx % cols
    const row = Math.floor(idx / cols)
    const u0 = (col * cellW) / 1024, u1 = ((col + 1) * cellW) / 1024
    const v1 = 1 - (row * cellH) / 1024, v0 = 1 - ((row + 1) * cellH) / 1024
    return makeSignQuad(face.w, face.h, u0, v0, u1, v1, face.worldMat)
  })
  const dirGeo = mergeGeometries(dirQuads, false)
  dirQuads.forEach(g => g.dispose())
  ownedGeos.push(dirGeo)
  const dirMesh = new Mesh(dirGeo, wayfindingMat)
  dirMesh.name = 'Level identification & directional signage'
  root.add(dirMesh)

  if (bronzeBoxParts.length > 0) {
    const bGeo = mergeGeometries(bronzeBoxParts, false)
    bronzeBoxParts.forEach(g => g.dispose())
    ownedGeos.push(bGeo)
    const bMesh = new Mesh(bGeo, frameBronzeMat)
    bMesh.name = 'Architectural sign bronze housings'
    root.add(bMesh)
  }

  if (champTrimParts.length > 0) {
    const cGeo = mergeGeometries(champTrimParts, false)
    champTrimParts.forEach(g => g.dispose())
    ownedGeos.push(cGeo)
    const cMesh = new Mesh(cGeo, frameChampagneMat)
    cMesh.name = 'Architectural sign champagne trim'
    root.add(cMesh)
  }

  if (rodMatrices.length > 0) {
    const rods = new InstancedMesh(rodGeo, frameBronzeMat, rodMatrices.length)
    rodMatrices.forEach((m, i) => rods.setMatrixAt(i, m))
    rods.computeBoundingSphere()
    rods.name = 'Ceiling sign suspension rods'
    ownedInstanced.push(rods)
    root.add(rods)
  }

  return {
    mesh: root,
    dispose: () => {
      for (const inst of ownedInstanced) inst.dispose()
      for (const g of ownedGeos) g.dispose()
      for (const m of ownedMats) m.dispose()
      for (const t of ownedTexs) t.dispose()
    },
  }
}
