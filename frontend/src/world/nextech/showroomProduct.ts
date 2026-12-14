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

// Parse privately so the prepared graph owns its resources and never uses the inspection cache.
export async function prepareShowroomProduct(bytes: ArrayBuffer, product: ProductDefinition, location: DisplayLocation) {
  const { scene: model, animations } = await new GLTFLoader().parseAsync(bytes, '')
  const geometry = new Set<BufferGeometry>()
  const materials = new Set<Material>()
  const textures = new Set<Texture>()
  const bitmaps = new Set<ImageBitmap>()
  const reducedImages = new Map<Texture['source'], TextureSource<HTMLCanvasElement>>()
  const artwork = new Map<Material, Texture>()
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
    for (const map of artwork.values()) map.dispose()
    for (const buffer of geometry) buffer.dispose()
    for (const material of materials) material.dispose()
    for (const texture of textures) texture.dispose()
    closeBitmaps()
  }
  try {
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
      applyPreviewFinishes(product.id, model, limit, { materials, artwork })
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
    await reduceDenseGeometry(display, geometry)
    batchStaticParts(display, geometry)
    const renderedGeometry = new Set<BufferGeometry>()
    const renderedMaterials = new Set<Material>()
    const renderedTextures = new Set<Texture>()
    display.traverse(mesh => {
      if (!(mesh instanceof Mesh)) return
      renderedGeometry.add(mesh.geometry)
      for (const material of [mesh.material].flat()) renderedMaterials.add(material)
    })
    for (const material of renderedMaterials) {
      for (const value of Object.values(material)) if (value instanceof Texture) renderedTextures.add(value)
    }
    for (const buffer of geometry) {
      if (!renderedGeometry.has(buffer)) { buffer.dispose(); geometry.delete(buffer) }
    }
    for (const material of materials) {
      if (renderedMaterials.has(material)) continue
      material.dispose()
      artwork.get(material)?.dispose()
      artwork.delete(material)
      materials.delete(material)
    }
    for (const texture of textures) {
      if (!renderedTextures.has(texture)) { texture.dispose(); textures.delete(texture) }
    }
    const images = new Set([...textures, ...artwork.values()].map(texture => texture.image as { width: number; height: number }))
    for (const image of bitmaps) {
      if (images.has(image)) continue
      if (!Cache.enabled) image.close()
      bitmaps.delete(image)
    }
    const buffers = new Set<ArrayBufferLike>()
    for (const buffer of geometry) {
      for (const attr of [buffer.index, ...Object.values(buffer.attributes), ...Object.values(buffer.morphAttributes).flat()]) {
        if (attr) buffers.add(attr.array.buffer)
      }
    }
    let retainedBytes = 0
    for (const image of images) retainedBytes += image.width * image.height * 4
    for (const buffer of buffers) retainedBytes += buffer.byteLength
    return { display, selection, retainedBytes, dispose }
  } catch (error) {
    dispose()
    throw error
  }
}

// One static display representation. The inspection scene keeps its own full-detail asset.
async function reduceDenseGeometry(display: Group, owned: Set<BufferGeometry>) {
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
