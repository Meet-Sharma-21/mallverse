import { Canvas, type ThreeEvent } from '@react-three/fiber'
import { useEffect, useMemo, useState } from 'react'
import { Box3, MathUtils, Mesh, NeutralToneMapping, Vector3, type Texture } from 'three'
import InspectionCamera, { type InspectionMode } from './InspectionCamera'
import PreviewEarbuds from './PreviewEarbuds'
import { earbudsInspectionModel } from './previewEarbudHinge'
import PreviewFinishes from './PreviewFinishes'
import ProductStudioSet, { productShadowLayer } from './ProductStudioSet'
import type { ProductDefinition } from './types'
import { acquireInspectionAsset } from './inspectionAssetCache'

export type InspectionProps = {
  product: ProductDefinition
  environment?: Texture
  active?: boolean
  mode: InspectionMode
  onTransitionEnd: () => void
  onSelect: () => void
  onHover: (hovering: boolean) => void
  reset: number
  rotating: boolean
  reducedMotion: boolean
  onInteract: () => void
  onReady: () => void
}

type Asset = Awaited<ReturnType<typeof acquireInspectionAsset>['result']>
type LoadResult = { url: string; asset: Asset } | { url: string; error: unknown }

function ProductStudio({ product, asset: { scene, animations }, ...props }: InspectionProps & { asset: Asset }) {
  const preview = import.meta.env.DEV && product.localPreview
  const animateEarbuds = preview && product.id === 'ELEC-EB-001'
  const pitch = product.camera?.modelPitchDegrees ?? 0
  const { model, dimensions } = useMemo(() => {
    // The copy owns its transforms. Geometry, materials and textures belong to the loader cache.
    const model = scene.clone(true)
    model.rotateX(MathUtils.degToRad(pitch))
    model.traverse(object => {
      if (object instanceof Mesh) {
        object.castShadow = true
        object.layers.enable(productShadowLayer)
      }
    })
    const bounds = new Box3().setFromObject(model, true)
    const center = bounds.getCenter(new Vector3())
    model.position.sub(new Vector3(center.x, bounds.min.y, center.z))
    return { model, dimensions: bounds.getSize(new Vector3()) }
  }, [pitch, scene])
  const inspectionModel = useMemo(() => animateEarbuds ? earbudsInspectionModel(model, animations) : undefined,
    [animateEarbuds, model, animations])
  const span = Math.max(dimensions.x, dimensions.y, dimensions.z)
  const { mode, onHover, onReady, onSelect, ...cameraProps } = props
  useEffect(onReady, [onReady])

  return (
    <>
      <ProductStudioSet span={span} environment={props.environment} />
      <primitive object={model} dispose={null}
        onPointerOver={mode === 'display' ? (event: ThreeEvent<PointerEvent>) => {
          if (event.pointerType === 'mouse' && event.buttons === 0) onHover(true)
        } : undefined}
        onPointerOut={mode === 'display' ? () => onHover(false) : undefined}
        onClick={mode === 'display' ? (event: ThreeEvent<MouseEvent>) => {
          if (event.button === 0 && event.delta <= 5) onSelect()
        } : undefined} />
      {preview && <PreviewFinishes model={model} id={product.id} />}
      {animateEarbuds && <PreviewEarbuds model={model} clips={animations} mode={props.active === false ? 'display' : mode} reducedMotion={props.reducedMotion} />}
      <InspectionCamera model={model} inspectionModel={inspectionModel} dimensions={dimensions} framingPadding={props.environment ? 1.36 : undefined} active={props.active} mode={mode} config={product.camera} {...cameraProps} />
    </>
  )
}

export function InspectionContent(props: InspectionProps) {
  const { modelUrl } = props.product
  const [loaded, setLoaded] = useState<LoadResult | null>(null)
  useEffect(() => {
    const lease = acquireInspectionAsset(modelUrl)
    let active = true
    void lease.result.then(asset => {
      if (active) setLoaded({ url: modelUrl, asset })
    }, error => {
      if (active) setLoaded({ url: modelUrl, error })
    })
    return () => {
      active = false
      lease.release()
    }
  }, [modelUrl])

  const current = loaded?.url === modelUrl ? loaded : null
  if (current && 'error' in current) throw current.error

  return current ? <ProductStudio {...props} asset={current.asset} /> : null
}

export default function ProductScene(props: InspectionProps) {
  return (
    <Canvas frameloop="demand" dpr={[1, 1.5]} shadows="variance"
      gl={{ toneMapping: NeutralToneMapping, toneMappingExposure: 0.94 }}
      scene={{ environmentIntensity: 0.75 }}
      fallback={<p className="viewer-message">Enable WebGL 2 to view this product.</p>}>
      <InspectionContent {...props} />
    </Canvas>
  )
}
