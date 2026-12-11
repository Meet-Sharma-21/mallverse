export type ProductCameraConfig = Readonly<{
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
  assetLicenceRef: string
  camera?: ProductCameraConfig
}>
