import type { ProductCameraConfig, ProductDefinition } from './types'

function electronics<Id extends `ELEC-${string}`>(
  id: Id, name: string, modelPath: string, camera?: ProductCameraConfig,
): ProductDefinition & { readonly id: Id } {
  return {
    id, name,
    categoryId: 'electronics',
    storeId: 'nextech',
    modelUrl: `${import.meta.env.BASE_URL}models/electronics/${modelPath}`,
    assetLicenceRef: id,
    camera,
  }
}

export const productCatalogue = [
  electronics('ELEC-HP-001', 'White Wireless Headphones', 'headphones/white-wireless-headphones.glb'),
  electronics('ELEC-SP-001', 'Smartphone', 'smartphones/nextech-smartphone-silver.glb',
    { displayAzimuthDegrees: -156, inspectionAzimuthDegrees: -167 }),
  electronics('ELEC-LP-001', 'Laptop', 'laptops/nextech-laptop.glb'),
  electronics('ELEC-TAB-001', 'Tablet', 'tablets/nextech-tablet.glb',
    { displayAzimuthDegrees: 26, inspectionAzimuthDegrees: 15 }),
  electronics('ELEC-SW-001', 'Smartwatch', 'smartwatches/nextech-smartwatch.glb'),
  electronics('ELEC-TV-001', 'Television', 'televisions/nextech-television.glb',
    { displayAzimuthDegrees: -159, inspectionAzimuthDegrees: -168 }),
  electronics('ELEC-EB-001', 'Wireless Earbuds', 'earbuds/nextech-wireless-earbuds.glb'),
  electronics('ELEC-MON-001', 'Computer Monitor', 'monitors/nextech-monitor.glb'),
] as const

export type CatalogueProductId = (typeof productCatalogue)[number]['id']
