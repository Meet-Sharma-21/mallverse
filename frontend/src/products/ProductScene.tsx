import { useGLTF } from '@react-three/drei'
import { Canvas, useThree, type ThreeEvent } from '@react-three/fiber'
import { Suspense, useEffect, useLayoutEffect, useMemo } from 'react'
import { Box3, Color, Mesh, MeshBasicMaterial, NeutralToneMapping, PlaneGeometry, PMREMGenerator, Scene, Vector3 } from 'three'
import InspectionCamera, { type InspectionMode } from './InspectionCamera'
import type { ProductDefinition } from './types'

const charcoal = '#191b1e'
const panels = [
  { position: [-3, 3.4, 3], size: [3.4, 4], tint: '#fff3e6', intensity: 3.1 },
  { position: [3, 1.5, 3], size: [3.5, 3.5], tint: '#f7faff', intensity: 1.85 },
  { position: [1.2, 3, -3], size: [2.5, 3.5], tint: '#f6f8ff', intensity: 2.5 },
] as const

type InspectionProps = {
  product: ProductDefinition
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

function StudioEnvironment() {
  const get = useThree(state => state.get)
  useLayoutEffect(() => {
    const { gl, scene, invalidate } = get()
    const room = new Scene()
    room.background = new Color(0.33, 0.33, 0.34)
    const plane = new PlaneGeometry()
    for (const { position, size, tint, intensity } of panels) {
      const material = new MeshBasicMaterial({ color: new Color(tint).multiplyScalar(intensity) })
      const panel = new Mesh(plane, material)
      panel.position.set(position[0], position[1], position[2])
      panel.scale.set(size[0], size[1], 1)
      panel.lookAt(0, 0, 0)
      room.add(panel)
    }
    const generator = new PMREMGenerator(gl)
    const reflectionMap = generator.fromScene(room, 0.055)
    for (const panel of room.children) {
      if (panel instanceof Mesh) panel.material.dispose()
    }
    plane.dispose()
    generator.dispose()
    scene.environment = reflectionMap.texture
    invalidate()
    return () => {
      scene.environment = null
      reflectionMap.dispose()
    }
  }, [get])
  return null
}

function ProductStudio({ product, ...props }: InspectionProps) {
  const { scene } = useGLTF(product.modelUrl, false, false)
  const { model, dimensions } = useMemo(() => {
    // The copy owns its transforms. Geometry, materials and textures belong to the loader cache.
    const model = scene.clone(true)
    model.traverse(object => {
      if (object instanceof Mesh) object.castShadow = true
    })
    const bounds = new Box3().setFromObject(model, true)
    const center = bounds.getCenter(new Vector3())
    model.position.sub(new Vector3(center.x, bounds.min.y, center.z))
    return { model, dimensions: bounds.getSize(new Vector3()) }
  }, [scene])
  const span = Math.max(dimensions.x, dimensions.y, dimensions.z)
  const { mode, onHover, onReady, onSelect, ...cameraProps } = props
  useEffect(onReady, [onReady])

  return (
    <>
      <StudioEnvironment />
      <color attach="background" args={[charcoal]} />
      <fog attach="fog" args={[charcoal, span * 2.6, span * 7]} />
      <spotLight castShadow position={[-span * 1.15, span * 2.3, span * 1.25]}
        color="#fff5eb" intensity={span ** 2 * 8} angle={0.57} penumbra={0.8}
        shadow-mapSize={[512, 512]} shadow-radius={7} shadow-blurSamples={8}
        shadow-camera-near={span * 0.5} shadow-camera-far={span * 5}
        shadow-bias={-0.00035} shadow-normalBias={span * 0.001}
        shadow-autoUpdate={false} shadow-needsUpdate />
      <directionalLight position={[3, 2, 4]} color="#f7faff" intensity={0.52} />
      <directionalLight position={[1, 3, -4]} color="#f1f5ff" intensity={0.48} />
      <primitive object={model} dispose={null}
        onPointerOver={mode === 'display' ? (event: ThreeEvent<PointerEvent>) => {
          if (event.pointerType === 'mouse' && event.buttons === 0) onHover(true)
        } : undefined}
        onPointerOut={mode === 'display' ? () => onHover(false) : undefined}
        onClick={mode === 'display' ? (event: ThreeEvent<MouseEvent>) => {
          if (event.button === 0 && event.delta <= 5) onSelect()
        } : undefined} />
      <mesh rotation-x={-Math.PI / 2} receiveShadow>
        <planeGeometry args={[span * 60, span * 60]} />
        <meshStandardMaterial color="#414346" roughness={0.94} envMapIntensity={0.35} />
      </mesh>
      <InspectionCamera model={model} dimensions={dimensions} mode={mode} config={product.camera} {...cameraProps} />
    </>
  )
}

export default function ProductScene(props: InspectionProps) {
  return (
    <Canvas frameloop="demand" dpr={[1, 1.5]} shadows="variance"
      gl={{ toneMapping: NeutralToneMapping, toneMappingExposure: 0.94 }}
      scene={{ environmentIntensity: 0.75 }}
      fallback={<p className="viewer-message">Enable WebGL 2 to view this product.</p>}>
      <Suspense fallback={null}><ProductStudio {...props} /></Suspense>
    </Canvas>
  )
}
