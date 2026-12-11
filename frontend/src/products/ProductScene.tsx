import { useGLTF } from '@react-three/drei'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Suspense, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { Box3, Color, Group, Mesh, MeshBasicMaterial, NeutralToneMapping, PerspectiveCamera, PlaneGeometry, PMREMGenerator, Scene, Vector3 } from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'

const modelUrl = '/models/electronics/headphones/white-wireless-headphones.glb'
const charcoal = '#191b1e'
const panels = [
  { position: [-3, 3.4, 3], size: [3.4, 4], tint: '#fff3e6', intensity: 3.1 },
  { position: [3, 1.5, 3], size: [3.5, 3.5], tint: '#f7faff', intensity: 1.85 },
  { position: [1.2, 3, -3], size: [2.5, 3.5], tint: '#f6f8ff', intensity: 2.5 },
] as const

type InspectionProps = {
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

function InspectionCamera({ model, dimensions, reset, rotating, reducedMotion, onInteract }:
  Omit<InspectionProps, 'onReady'> & { model: Group; dimensions: Vector3 }) {
  const { get, size, invalidate } = useThree()
  const controls = useRef<OrbitControls | null>(null)

  useLayoutEffect(() => {
    const { camera, gl } = get()
    if (!(camera instanceof PerspectiveCamera)) return
    const target = new Vector3(0, dimensions.y / 2, 0)
    const radius = dimensions.length() / 2
    const halfFov = camera.fov * Math.PI / 360
    const aspect = size.width / size.height
    const direction = new Vector3(0.71, 0.21, 1).normalize()
    const right = new Vector3().crossVectors(camera.up, direction).normalize()
    const up = new Vector3().crossVectors(direction, right)
    // Fit the actual silhouette so empty box corners do not shrink the opening view.
    const point = new Vector3()
    const margin = 1.21 / Math.tan(halfFov)
    let distance = 0
    model.updateWorldMatrix(true, true)
    model.traverse(object => {
      if (!(object instanceof Mesh)) return
      const vertices = object.geometry.getAttribute('position')
      for (let index = 0; index < vertices.count; index++) {
        object.getVertexPosition(index, point).applyMatrix4(object.matrixWorld).sub(target)
        const extent = Math.max(Math.abs(point.dot(up)), Math.abs(point.dot(right)) / aspect)
        distance = Math.max(distance, point.dot(direction) + extent * margin)
      }
    })
    camera.near = radius * 0.025
    camera.far = distance * 24
    camera.updateProjectionMatrix()
    camera.position.copy(target).addScaledVector(direction, distance)
    const orbit = new OrbitControls(camera, gl.domElement)
    orbit.target.copy(target)
    orbit.minDistance = radius * 1.18
    orbit.maxDistance = distance * 1.85
    orbit.minPolarAngle = Math.PI * 0.10
    orbit.maxPolarAngle = Math.PI * 0.495
    orbit.enablePan = false
    orbit.enableDamping = !reducedMotion
    orbit.dampingFactor = 0.095
    orbit.autoRotateSpeed = 0.85
    orbit.addEventListener('change', invalidateFrame)
    orbit.addEventListener('start', onInteract)
    controls.current = orbit
    orbit.update()
    invalidate()
    function invalidateFrame() { invalidate() }
    return () => {
      orbit.removeEventListener('change', invalidateFrame)
      orbit.removeEventListener('start', onInteract)
      orbit.dispose()
      controls.current = null
    }
  }, [get, size.width, size.height, model, dimensions, reset, reducedMotion, onInteract, invalidate])

  useEffect(() => { invalidate() }, [rotating, invalidate])

  useFrame((_, delta) => {
    const orbit = controls.current
    if (!orbit) return
    orbit.autoRotate = rotating
    orbit.update(Math.min(delta, 0.05))
    if (rotating) invalidate()
  })
  return null
}

function HeadphoneStudio(props: InspectionProps) {
  const { scene } = useGLTF(modelUrl, false, false)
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
  const { onReady } = props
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
      <primitive object={model} dispose={null} />
      <mesh rotation-x={-Math.PI / 2} receiveShadow>
        <planeGeometry args={[span * 60, span * 60]} />
        <meshStandardMaterial color="#414346" roughness={0.94} envMapIntensity={0.35} />
      </mesh>
      <InspectionCamera model={model} dimensions={dimensions} {...props} />
    </>
  )
}

export default function ProductScene(props: InspectionProps) {
  return (
    <Canvas frameloop="demand" dpr={[1, 1.5]} shadows="variance"
      gl={{ toneMapping: NeutralToneMapping, toneMappingExposure: 0.94 }}
      scene={{ environmentIntensity: 0.75 }} camera={{ fov: 35 }}
      fallback={<p className="viewer-message">Enable WebGL 2 to view the headphones.</p>}>
      <Suspense fallback={null}><HeadphoneStudio {...props} /></Suspense>
    </Canvas>
  )
}
