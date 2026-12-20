import { useState } from 'react'
import headphones from '../home/collection-headphones.webp'
import laptop from '../home/collection-laptop.webp'
import watch from '../home/collection-smartwatch.webp'
import type { ProductDefinition } from '../products/types'
import { CANONICAL_STORE_SLUG } from './catalogueState'

// Only called with a descriptor verified against the listing's mall, store and media.
function studioStill(product?: ProductDefinition) {
  if (product?.storeId !== CANONICAL_STORE_SLUG) return
  switch (product.id) {
    case 'ELEC-HP-001': return headphones
    case 'ELEC-SW-001': return watch
    case 'ELEC-LP-001': return laptop
  }
}

// Simple device symbols for listings without a studio photograph.
function deviceSymbol(product?: ProductDefinition) {
  switch (product?.storeId === CANONICAL_STORE_SLUG && product.id) {
    case 'ELEC-EB-001':
      return <>
        <path d="M42 23c-12-9-26-2-26 10 0 10 7 16 17 16l6 25a5 5 0 0 0 10-2l-6-35c4-5 4-10-1-14ZM78 23c12-9 26-2 26 10 0 10-7 16-17 16l-6 25a5 5 0 0 1-10-2l6-35c-4-5-4-10 1-14Z"/>
        <path d="M29 20c-9 6-6 25 5 28m57-28c9 6 6 25-5 28M38 30l1 5m43-5-1 5M39 68l9-2m33 2-9-2"/>
      </>
    case 'ELEC-SP-001':
      return <>
        <rect x="40" y="10" width="40" height="78" rx="7"/>
        <path d="M55 15h10M54 83h12M37 26v7m0 5v7m46-12v10"/>
      </>
    case 'ELEC-TAB-001':
      return <>
        <rect x="16" y="14" width="88" height="64" rx="5"/>
        <rect x="20" y="18" width="80" height="56" rx="2"/>
        <path d="M86 85H36l-6 2 6 2h50a2 2 0 0 0 0-4Z"/>
      </>
    case 'ELEC-TV-001':
      return <>
        <rect x="7" y="16" width="106" height="60" rx="2"/>
        <path d="M29 76l-9 8m71-8 9 8M7 72h106"/>
      </>
    case 'ELEC-MON-001':
      return <path d="M10 16q50 6 100 0v56q-50 6-100 0ZM10 67q50 6 100 0M56 75v10h8V75M42 86h36"/>
    default:
      return <path d="M20 78 36 22l24 42 24-42 16 56M34 78l8-28 18 30 18-30 8 28"/>
  }
}

export function BoutiqueVisual({ product, featured = false }: { product?: ProductDefinition; featured?: boolean }) {
  const src = studioStill(product)
  const [failed, setFailed] = useState<string>()
  return src && src !== failed
    ? <img src={src} alt="" width="987" height="987" loading={featured ? 'eager' : 'lazy'}
        decoding="async" onError={() => setFailed(src)} />
    : <svg aria-hidden="true" viewBox="0 0 120 100" fill="none" stroke="currentColor"
        strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">{deviceSymbol(product)}</svg>
}
