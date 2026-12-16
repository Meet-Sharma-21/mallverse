import { Canvas, useThree } from '@react-three/fiber'
import { Component, useLayoutEffect, useState, type ReactNode } from 'react'
import { MathUtils, NeutralToneMapping, PerspectiveCamera } from 'three'
import { buildAtrium } from './architecture'
import { createAtriumSigns } from './signage'
import './atrium.css'

const viewpoints = {
  overview: { label: 'Overview', position: [14, 21.7, 15.7], target: [-4, 12.0, -4], fov: 66, shift: 0 },
  arrival: { label: 'Arrival lobby', position: [0.8, 1.66, 34.6], target: [0, 2.50, 12], fov: 52, shift: 0.46 },
  atrium: { label: 'Atrium floor', position: [10.8, 1.66, 14.8], target: [-6, 4.2, -11], fov: 53, shift: 0.49 },
} as const

type Viewpoint = keyof typeof viewpoints

function AtriumFallback() {
  return <p role="status">The Grand Atrium preview requires WebGL 2.</p>
}

class AtriumBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() { return this.state.failed ? <AtriumFallback /> : this.props.children }
}

function Architecture() {
  const get = useThree(state => state.get)
  useLayoutEffect(() => {
    const { scene, gl, invalidate } = get()
    const { group, dispose } = buildAtrium()
    const signs = createAtriumSigns()
    if (signs) group.add(signs.mesh)
    scene.add(group)
    gl.shadowMap.needsUpdate = true
    invalidate()
    return () => {
      group.removeFromParent()
      signs?.dispose()
      dispose()
    }
  }, [get])
  return null
}

function ViewCamera({ view }: { view: Viewpoint }) {
  const get = useThree(state => state.get)
  const { width, height } = useThree(state => state.size)
  useLayoutEffect(() => {
    const { camera, invalidate } = get()
    if (!(camera instanceof PerspectiveCamera) || width <= 0 || height <= 0) return
    const { position, target, fov, shift } = viewpoints[view]
    const aspect = width / height
    // Keep sufficient horizontal coverage in portrait while preserving the
    // selected eye position and subject. Wide screens retain the native lens.
    const portraitFov = MathUtils.radToDeg(2 * Math.atan(Math.tan(MathUtils.degToRad(view === 'overview' ? 25 : 19)) / aspect))
    camera.fov = Math.min(106, Math.max(fov, portraitFov))
    camera.position.fromArray(position)
    camera.lookAt(target[0], target[1], target[2])
    camera.updateProjectionMatrix()
    // Shift the lens upward while keeping verticals close to plumb at eye level.
    camera.projectionMatrix.elements[9] = shift
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert()
    invalidate()
  }, [get, width, height, view])
  return null
}

export default function GrandAtrium() {
  const [view, setView] = useState<Viewpoint>('overview')
  return (
    <section className="atrium-view" aria-labelledby="atrium-title">
      <header className="atrium-header">
        <h1 id="atrium-title">Grand Atrium</h1>
        <div className="atrium-viewpoints" role="group" aria-label="Atrium viewpoint">
          {(Object.keys(viewpoints) as Viewpoint[]).map(key => (
            <button key={key} type="button" aria-pressed={view === key} onClick={() => setView(key)}>
              {viewpoints[key].label}
            </button>
          ))}
        </div>
      </header>
      <div className="atrium-stage" role="region" aria-label={`Grand Atrium preview · ${viewpoints[view].label}`}>
        <AtriumBoundary>
          <Canvas shadows={{ enabled: true, autoUpdate: false }} frameloop="demand" dpr={[1, 1.5]} camera={{ near: 0.12, far: 220 }}
            gl={{ toneMapping: NeutralToneMapping }} fallback={<AtriumFallback />}>
            <color attach="background" args={['#d9e5eb']} />
            <hemisphereLight args={['#f5f8ff', '#d9d1c7', 1.52]} />
            <directionalLight position={[-11, 23, 9]} color="#fff4e5" intensity={1.75} castShadow
              shadow-mapSize={[1024, 1024]} shadow-intensity={0.36} shadow-normalBias={0.036} shadow-radius={1.7}
              shadow-camera-left={-36} shadow-camera-right={36} shadow-camera-top={32} shadow-camera-bottom={-32}
              shadow-camera-far={72} />
            <directionalLight position={[0, -3, 23]} color="#fff3e1" intensity={0.33} />
            <Architecture />
            <ViewCamera view={view} />
          </Canvas>
        </AtriumBoundary>
      </div>
      <p className="atrium-caption">Architectural preview · Fixed viewpoints · Storefronts and upper floors are visual shells</p>
    </section>
  )
}
