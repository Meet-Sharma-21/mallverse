import type { ProductDefinition } from './types'

const headphonesAssetId = 'ELEC-HP-001'

export const productCatalogue = [
  {
    id: headphonesAssetId,
    name: 'White Wireless Headphones',
    categoryId: 'electronics',
    storeId: 'nextech',
    modelUrl: `${import.meta.env.BASE_URL}models/electronics/headphones/white-wireless-headphones.glb`,
    assetLicenceRef: headphonesAssetId,
  },
] as const satisfies readonly ProductDefinition[]
