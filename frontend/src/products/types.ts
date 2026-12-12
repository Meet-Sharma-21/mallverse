export type ProductCameraConfig = Readonly<{
  // Optional display orientation applied before computing model bounds.
  modelPitchDegrees?: number
  fieldOfViewDegrees?: number
  // Horizontal angle about the model. Zero faces it from positive Z.
  displayAzimuthDegrees?: number
  inspectionAzimuthDegrees?: number
}>

export type ProductDefinition = Readonly<{
  id: string
  name: string
  categoryId: string
  storeId: string
  modelUrl: string
  // Local preview candidates are pending publication review.
  assetLicenceRef: string | null
  localPreview?: true
  camera?: ProductCameraConfig
}>
