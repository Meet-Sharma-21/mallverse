import { useMemo } from 'react'
import { atriumDirectoryStores, atriumFloorIdentificationSigns } from '../world/atrium/layout.ts'
import { CANONICAL_MALL_SLUG } from './catalogueState.ts'
import { reconcileDirectory } from './directory.ts'
import { useCommerce } from './useCommerce.ts'

const layout = {
  mallSlug: CANONICAL_MALL_SLUG,
  floorCodes: atriumFloorIdentificationSigns.map(floor => floor.code),
  stores: atriumDirectoryStores,
}

export function useMallDirectory() {
  const { state: { mall, floors, stores } } = useCommerce()
  return useMemo(() => reconcileDirectory(layout, mall ? {
    mallSlug: mall.slug, floors, stores,
  } : null), [mall, floors, stores])
}
