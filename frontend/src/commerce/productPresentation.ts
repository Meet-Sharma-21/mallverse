import { isSafeAssetKey, resolveAssetUrl, type Availability, type MediaSummary } from '../api/index.ts'
import type { ProductDefinition } from '../products/types.ts'

export function presentDetailStock(availability: Availability | null | undefined, stale: boolean) {
  if (stale) return { kind: 'stale', label: 'Availability unconfirmed' } as const
  const quantity = availability?.available_quantity
  if (quantity == null || !Number.isSafeInteger(quantity) || quantity < 0 || availability?.in_stock !== (quantity > 0)) {
    return { kind: 'unavailable', label: 'Availability unknown' } as const
  }
  return quantity > 0
    ? { kind: 'in_stock', label: `${quantity} available` } as const
    : { kind: 'out_of_stock', label: 'Out of stock' } as const
}

export function approvedModelMedia(
  media: readonly MediaSummary[],
  descriptor?: ProductDefinition,
): MediaSummary | undefined {
  if (!descriptor?.assetLicenceRef || descriptor.localPreview) return undefined
  return media.find(item => item.kind === 'model_3d' && item.licence_ref === descriptor.assetLicenceRef &&
    isSafeAssetKey(item.asset_key, { allowPremiumPreview: false }) &&
    resolveAssetUrl(item.asset_key, { allowPremiumPreview: false }) === descriptor.modelUrl)
}
