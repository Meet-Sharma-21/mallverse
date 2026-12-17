import { Canvas, useFrame, useThree } from '@react-three/fiber'
import {
  Component, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode,
} from 'react'
import { MathUtils, NeutralToneMapping, PerspectiveCamera } from 'three'
import { buildAtrium } from './architecture'
import { createAtriumEnvironment } from './environment'
import { createAtriumSky } from './lighting'
import { createAtriumSigns } from './signage'
import './atrium.css'

const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)')
function subscribeMotion(listener: () => void) {
  motionPreference.addEventListener('change', listener)
  return () => motionPreference.removeEventListener('change', listener)
}

function subscribeVisibility(listener: () => void) {
  document.addEventListener('visibilitychange', listener)
  return () => document.removeEventListener('visibilitychange', listener)
}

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

function Architecture({ animateWater }: { animateWater: boolean }) {
  const get = useThree(state => state.get)
  const updateWaterRef = useRef<((elapsed: number) => void) | null>(null)
  const elapsedRef = useRef(0.4)

  useLayoutEffect(() => {
    const { scene, gl, invalidate } = get()
    let mounted = true
    const anisotropy = Math.min(4, gl.capabilities.getMaxAnisotropy()) || 1
    const previousBackground = scene.background
    const sky = createAtriumSky()
    scene.background = sky
    const env = createAtriumEnvironment(gl, scene, invalidate)
    let markDirty: (() => void) | null = null
    const refreshScene = () => {
      if (!mounted) return
      gl.shadowMap.needsUpdate = true
      env.capture()
      markDirty?.()
      invalidate()
    }
    const { group, markReflectionDirty, updateFountain, dispose } = buildAtrium(anisotropy, refreshScene)
    markDirty = markReflectionDirty
    updateWaterRef.current = updateFountain
    updateFountain(elapsedRef.current)
    const signs = createAtriumSigns(anisotropy)
    if (signs) group.add(signs.mesh)
    scene.add(group)
    refreshScene()
    return () => {
      mounted = false
      updateWaterRef.current = null
      group.removeFromParent()
      signs?.dispose()
      dispose()
      env.dispose()
      scene.background = previousBackground
      sky.dispose()
    }
  }, [get])

  useEffect(() => {
    if (animateWater) get().invalidate()
  }, [animateWater, get])

  useFrame(({ invalidate }, delta) => {
    if (!animateWater || !updateWaterRef.current) return
    elapsedRef.current += Math.min(0.05, Math.max(0, delta))
    updateWaterRef.current(elapsedRef.current)
    invalidate()
  })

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
  const reducedMotion = useSyncExternalStore(subscribeMotion, () => motionPreference.matches)
  const visible = useSyncExternalStore(subscribeVisibility, () => document.visibilityState === 'visible')
  const animateWater = !reducedMotion && visible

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
            <hemisphereLight args={['#e9f1fa', '#a89b8a', 0.48]} />
            <directionalLight position={[-11, 23, 9]} color="#fff3e0" intensity={2.30} castShadow
              shadow-mapSize={[2048, 2048]} shadow-intensity={0.60} shadow-normalBias={0.025} shadow-bias={-0.0002} shadow-radius={2.2}
              shadow-camera-left={-32} shadow-camera-right={32} shadow-camera-top={28} shadow-camera-bottom={-28}
              shadow-camera-near={2} shadow-camera-far={64} />
            <directionalLight position={[0, -3, 23]} color="#fff3e1" intensity={0.14} />
            <Architecture animateWater={animateWater} />
            <ViewCamera view={view} />
          </Canvas>
        </AtriumBoundary>
      </div>
      <p className="atrium-caption">Architectural preview · Fixed viewpoints · Storefronts and upper floors are visual shells</p>
    </section>
  )
}
