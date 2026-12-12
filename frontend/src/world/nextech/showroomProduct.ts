import {
  Cache, Group, Material, Mesh, MeshPhysicalMaterial, TextureSource, Texture, type BufferGeometry,
} from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { applyPreviewFinishes } from '../../products/applyPreviewFinishes'
import { createHinge, open, seek } from '../../products/previewEarbudHinge'
import type { ProductDefinition } from '../../products/types'
import type { DisplayLocation } from './displayLocations'
import { placeProduct } from './productPlacement'

// These GLBs have embedded images. Parsing the bytes privately keeps showroom GPU
// resources independent of the inspection loader's cache, including during teardown.
export async function loadShowroomProduct(product: ProductDefinition, location: DisplayLocation, signal: AbortSignal) {
  const response = await fetch(product.modelUrl, { signal })
  if (!response.ok) throw new Error(`Model request returned ${response.status}`)
  const bytes = await response.arrayBuffer()
  signal.throwIfAborted()
  const { scene: model, animations } = await new GLTFLoader().parseAsync(bytes, '')
  const geometry = new Set<BufferGeometry>()
  const materials = new Set<Material>()
  const textures = new Set<Texture>()
  const bitmaps = new Set<ImageBitmap>()
  const reducedImages = new Map<Texture['source'], TextureSource<HTMLCanvasElement>>()
  let releaseFinishes: (() => void) | undefined
  model.traverse(mesh => {
    if (!(mesh instanceof Mesh)) return
    geometry.add(mesh.geometry)
    for (const material of [mesh.material].flat()) {
      materials.add(material)
      for (const value of Object.values(material)) {
        if (!(value instanceof Texture)) continue
        textures.add(value)
        if (typeof ImageBitmap !== 'undefined' && value.image instanceof ImageBitmap) bitmaps.add(value.image)
      }
    }
  })

  function closeBitmaps() {
    // Three can share decoded images between loaders if its global cache is enabled.
    if (!Cache.enabled) for (const image of bitmaps) image.close()
    bitmaps.clear()
  }
  function dispose() {
    releaseFinishes?.()
    for (const buffer of geometry) buffer.dispose()
    for (const material of materials) material.dispose()
    for (const texture of textures) texture.dispose()
    closeBitmaps()
  }
  try {
    signal.throwIfAborted()
    const limit = ['ELEC-TV-001', 'ELEC-MON-001', 'ELEC-LP-001'].includes(product.id) ? 512 : 256
    for (const texture of textures) {
      const image = texture.image as ImageBitmap | HTMLImageElement
      const ratio = limit / Math.max(image.width, image.height)
      if (ratio >= 1) continue
      const original = texture.source
      let reduced = reducedImages.get(original)
      if (!reduced) {
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(image.width * ratio))
        canvas.height = Math.max(1, Math.round(image.height * ratio))
        const ctx = canvas.getContext('2d')!
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
        reduced = new TextureSource(canvas)
        reducedImages.set(original, reduced)
      }
      // Preserve sampler, colour space, UV channel and texture transforms.
      texture.source = reduced
      texture.needsUpdate = true
    }
    for (const image of bitmaps) {
      if (![...textures].some(texture => texture.image === image)) {
        if (!Cache.enabled) image.close()
        bitmaps.delete(image)
      }
    }
    reducedImages.clear()
    for (const material of materials) {
      if (!(material instanceof MeshPhysicalMaterial) || !material.transmission) continue
      material.transmission = 0
      material.opacity = material.name === 'Glass' ? 0.085 : 0.23
      material.transparent = true
      material.depthWrite = false
      material.forceSinglePass = true
    }

    model.rotateX((product.camera?.modelPitchDegrees ?? 0) * Math.PI / 180)
    if (import.meta.env.DEV && product.localPreview) {
      releaseFinishes = applyPreviewFinishes(product.id, model, limit)
      if (product.id === 'ELEC-EB-001') {
        const hinge = createHinge(model, animations)
        if (hinge) {
          seek(hinge.mixer, hinge.action, open)
          const lid = model.getObjectByName('Top_9')!
          const pose = lid.quaternion.clone()
          hinge.mixer.stopAllAction()
          hinge.mixer.uncacheRoot(model)
          lid.quaternion.copy(pose)
        }
      }
    }
    const { display, selection } = placeProduct(model, product, location)
    await reduceDenseGeometry(display, geometry, signal)
    batchStaticParts(display, geometry)
    const rendered = new Set<BufferGeometry>()
    display.traverse(mesh => { if (mesh instanceof Mesh) rendered.add(mesh.geometry) })
    for (const buffer of geometry) {
      if (!rendered.has(buffer)) { buffer.dispose(); geometry.delete(buffer) }
    }
    return { display, selection, dispose }
  } catch (error) {
    dispose()
    throw error
  }
}

// One static display representation. The inspection scene keeps its own full-detail asset.
async function reduceDenseGeometry(display: Group, owned: Set<BufferGeometry>, signal: AbortSignal) {
  const parts = new Map<BufferGeometry, Mesh[]>()
  display.traverse(mesh => {
    if (!(mesh instanceof Mesh) || 'isSkinnedMesh' in mesh || mesh.geometry.groups.length) return
    const geometry = mesh.geometry
    if ((geometry.index?.count ?? geometry.attributes.position.count) < 12000) return
    const meshes = parts.get(geometry) ?? []
    meshes.push(mesh)
    parts.set(geometry, meshes)
  })
  if (!parts.size || typeof WebAssembly === 'undefined') return
  const { SimplifyModifier } = await import('three/addons/modifiers/SimplifyModifier.js')
  const modifier = new SimplifyModifier()
  for (const [geometry, meshes] of parts) {
    signal.throwIfAborted()
    const count = geometry.attributes.position.count
    const reduced = await modifier.modify(geometry, Math.floor(count * 0.66))
    owned.add(reduced)
    for (const mesh of meshes) mesh.geometry = reduced
  }
}

// Combine compatible opaque parts within a single product. Transparent surfaces
// keep their independent sort order. Single meshes retain their authored buffers.
function batchStaticParts(display: Group, owned: Set<BufferGeometry>) {
  display.updateMatrixWorld(true)
  const toLocal = display.matrixWorld.clone().invert()
  const batches = new Map<string, Mesh[]>()
  display.traverse(mesh => {
    if (!(mesh instanceof Mesh)) return
    mesh.castShadow = false
    mesh.receiveShadow = true
    const material = mesh.material
    if (Array.isArray(material) || material.transparent || mesh.matrixWorld.determinant() <= 0) return
    const key = [material.uuid, !!mesh.geometry.index, ...Object.keys(mesh.geometry.attributes).sort()].join('/')
    const parts = batches.get(key) ?? []
    parts.push(mesh)
    batches.set(key, parts)
  })
  for (const parts of batches.values()) {
    if (parts.length < 2) continue
    const buffers = parts.map(mesh => mesh.geometry.clone().applyMatrix4(toLocal.clone().multiply(mesh.matrixWorld)))
    const merged = mergeGeometries(buffers)
    for (const buffer of buffers) buffer.dispose()
    if (!merged) continue
    const mesh = new Mesh(merged, parts[0].material)
    mesh.receiveShadow = true
    display.add(mesh)
    owned.add(merged)
    for (const part of parts) part.removeFromParent()
  }
}
