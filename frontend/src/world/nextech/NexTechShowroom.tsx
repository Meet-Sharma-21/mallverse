import { Component, useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import { Canvas, useThree } from '@react-three/fiber'
import { NeutralToneMapping, PMREMGenerator, Vector3 } from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { buildShowroom } from './architecture'
import { layout, viewpoints, type Viewpoint } from './layout'
import { loadSurfaceImages, type SurfaceImages } from './surfaceMaps'
import './showroom.css'

function ShowroomFallback() {
  return <p className="zone-message" role="alert">The showroom could not open. Enable WebGL 2 and hardware acceleration, then refresh.</p>
}

class ZoneBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() { return this.state.failed ? <ShowroomFallback /> : this.props.children }
}

export function NexTechZone({ images }: { images: SurfaceImages }) {
  const get = useThree(state => state.get)
  useLayoutEffect(() => {
    const { gl, scene, invalidate } = get()
    const { zone, dispose } = buildShowroom(images, Math.min(4, gl.capabilities.getMaxAnisotropy()) || 1)
    scene.add(zone)
    scene.updateMatrixWorld(true)
    // Bake local ceiling diffusers, finishes and surrounding architecture into one reflection probe.
    const generator = new PMREMGenerator(gl)
    const probe = generator.fromScene(scene, 0.025, 0.1, 48,
      { size: 128, position: new Vector3(0, layout.height * 0.46, 0) })
    generator.dispose()
    const previous = scene.environment
    scene.environment = probe.texture
    invalidate()
    return () => {
      scene.environment = previous
      scene.remove(zone)
      probe.dispose()
      dispose()
    }
  }, [get, images])
  return (
    <>
      <hemisphereLight args={['#f0f3fa', '#cac4bd', 1.85]} />
      <directionalLight castShadow position={[1.5, layout.height - 0.4, layout.depth * 0.32]}
        intensity={1.05} color="#fff9f1" shadow-mapSize={[1024, 1024]}
        shadow-camera-left={-12} shadow-camera-right={12} shadow-camera-top={8}
        shadow-camera-bottom={-8} shadow-camera-far={35} shadow-normalBias={0.025}
        shadow-autoUpdate={false} shadow-needsUpdate />
      <spotLight position={[0, layout.height - 0.4, -layout.depth * 0.25]}
        target-position={[0, 2, -layout.depth / 2]} onUpdate={light => light.target.updateMatrixWorld()} intensity={45}
        angle={1.06} penumbra={0.94} color="#ffe7c4" />
      <pointLight position={[-layout.width * 0.25, layout.height - 0.5, 1]} intensity={13} color="#fff8ed" />
    </>
  )
}

function OverviewCamera({ view, revision }: { view: Viewpoint; revision: number }) {
  const get = useThree(state => state.get)
  useLayoutEffect(() => {
    const { camera, gl, invalidate } = get()
    const pose = viewpoints[view]
    const radius = Math.min(layout.width, layout.depth) / 2 - 0.6
    const target = new Vector3(0, 1.45, 0)
    camera.position.setFromSphericalCoords(radius * pose.distance,
      Math.PI / 2 - pose.elevation, pose.azimuth).add(target)
    const controls = new OrbitControls(camera, gl.domElement)
    controls.target.copy(target)
    controls.enablePan = false
    controls.minDistance = radius * 0.55
    controls.maxDistance = radius
    controls.minPolarAngle = Math.acos((layout.height - 0.6 - target.y) / radius)
    controls.maxPolarAngle = Math.PI / 2 - 0.055
    controls.rotateSpeed = 0.5
    const requestFrame = () => invalidate()
    controls.addEventListener('change', requestFrame)
    controls.update()
    invalidate()
    return () => {
      controls.removeEventListener('change', requestFrame)
      controls.dispose()
    }
  }, [get, view, revision])
  return null
}

export default function NexTechShowroom() {
  const [view, setView] = useState<Viewpoint>('aisle')
  const [revision, setRevision] = useState(0)
  const [images, setImages] = useState<SurfaceImages | null>(null)
  useEffect(() => {
    let active = true
    void loadSurfaceImages().then(result => {
      if (active) setImages(result)
    })
    return () => { active = false }
  }, [])
  function reset() {
    setView('aisle')
    setRevision(value => value + 1)
  }
  return (
    <section className="zone-view" aria-labelledby="zone-title">
      <h1 id="zone-title">NexTech Showroom</h1>
      <ZoneBoundary>
        <div className="zone-stage">
          {images ? <Canvas frameloop="demand" dpr={[1, 1.5]} shadows="percentage"
            camera={{ fov: 64, near: 0.08, far: 60 }}
            gl={{ toneMapping: NeutralToneMapping, toneMappingExposure: 1 }}
            fallback={<ShowroomFallback />}>
            <color attach="background" args={['#c3c1bd']} />
            <NexTechZone images={images} />
            <OverviewCamera view={view} revision={revision} />
          </Canvas> : <p className="zone-message" role="status">Loading showroom materials…</p>}
        </div>
        {images && (!images.marble || !images.metal) && <p role="status">
          Using a simplified finish for {[
            !images.marble && 'marble', !images.metal && 'titanium',
          ].filter(Boolean).join(' and ')}. Reopen the showroom to retry.
        </p>}
        <div className="zone-controls">
          <p>Drag to orbit · Scroll or pinch to zoom</p>
          <label>Viewpoint
            <select value={view} onChange={event => setView(event.target.value as Viewpoint)}>
              {(Object.keys(viewpoints) as Viewpoint[]).map(key =>
                <option key={key} value={key}>{viewpoints[key].label}</option>)}
            </select>
          </label>
          <button type="button" onClick={reset}>Reset view</button>
        </div>
      </ZoneBoundary>
    </section>
  )
}
