import earbuds from '../home/collection-earbuds.webp'
import headphones from '../home/collection-headphones.webp'
import laptop from '../home/collection-laptop.webp'
import monitor from '../home/collection-monitor.webp'
import smartphone from '../home/collection-smartphone.webp'
import watch from '../home/collection-smartwatch.webp'
import tablet from '../home/collection-tablet.webp'
import television from '../home/collection-television.webp'
import type { CatalogueProductId } from '../products/catalog'
import type { ProductDefinition } from '../products/types'
import { CANONICAL_STORE_SLUG } from './catalogueState'

// Reusable CC0-derived studio renders (987×987 WebP) keyed by verified NexTech product ID.
export const productStudioImages: Readonly<Record<CatalogueProductId, string>> = {
  'ELEC-HP-001': headphones,
  'ELEC-EB-001': earbuds,
  'ELEC-SP-001': smartphone,
  'ELEC-TAB-001': tablet,
  'ELEC-LP-001': laptop,
  'ELEC-SW-001': watch,
  'ELEC-MON-001': monitor,
  'ELEC-TV-001': television,
}

// Only resolves for a descriptor verified against the listing's mall, store and media.
export function getProductStudioImage(product?: ProductDefinition): string | undefined {
  if (product?.storeId !== CANONICAL_STORE_SLUG) return undefined
  return Object.hasOwn(productStudioImages, product.id)
    ? productStudioImages[product.id as CatalogueProductId]
    : undefined
}

// Only URL strings are bundled here. The browser requests the matching
// stills when the verified catalogue detail mounts, never the whole set.
const stills = import.meta.glob<string>('./gallery/*.webp', { eager: true, import: 'default' })

export function galleryAngles(product: ProductDefinition) {
  const studio = getProductStudioImage(product)
  if (!studio) return []
  const front = (product.camera?.displayAzimuthDegrees ?? 0) < -90 ? 180 : 0
  const angles = [{ title: 'Studio view', url: studio, azimuth: product.camera?.displayAzimuthDegrees }]
  for (const [suffix, title, offset] of [
    ['face', 'Straight on', 0], ['turn', 'Side angle', -58], ['reverse', 'Reverse view', 164],
  ] as const) {
    const url = stills[`./gallery/${product.id}-${suffix}.webp`]
    if (url) angles.push({ title, url, azimuth: front + offset })
  }
  return angles
}
