import type { ProductDefinition } from './types.js'

export const premiumPreviewMode = 'premium-preview'
export const premiumPreviewRoute = '__premium-preview/'

type PreviewAsset = Pick<ProductDefinition, 'camera'> & { filename: string }

export const premiumAssets: Readonly<Partial<Record<string, PreviewAsset>>> = {
  'ELEC-SP-001': { filename: 'premium-smartphone.glb', camera: { modelPitchDegrees: -90, displayAzimuthDegrees: -156, inspectionAzimuthDegrees: -167 } },
  'ELEC-LP-001': { filename: 'premium-laptop.glb' },
  'ELEC-TAB-001': { filename: 'premium-tablet.glb', camera: { displayAzimuthDegrees: 18, inspectionAzimuthDegrees: 12 } },
  'ELEC-SW-001': { filename: 'premium-smartwatch.glb', camera: { displayAzimuthDegrees: 11, inspectionAzimuthDegrees: 5 } },
  'ELEC-EB-001': { filename: 'premium-earbuds.glb' },
  'ELEC-TV-001': { filename: 'premium-television.glb' },
  'ELEC-MON-001': { filename: 'premium-monitor.glb', camera: { displayAzimuthDegrees: 52, inspectionAzimuthDegrees: 43 } },
}

export function previewProduct(product: ProductDefinition, base: string): ProductDefinition {
  const candidate = premiumAssets[product.id]
  return candidate ? {
    ...product,
    modelUrl: `${base}${premiumPreviewRoute}${candidate.filename}`,
    assetLicenceRef: null,
    localPreview: true,
    camera: candidate.camera,
  } : product
}
