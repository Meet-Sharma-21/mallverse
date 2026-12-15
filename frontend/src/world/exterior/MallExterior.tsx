import { Canvas, useThree } from '@react-three/fiber'
import { Component, useLayoutEffect, useState, type ReactNode } from 'react'
import { MathUtils, NeutralToneMapping, PerspectiveCamera, Vector3 } from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { createPlayerView } from '../../player/playerCamera'
import { buildExterior } from './architecture'
import { exteriorLayout } from './layout'
import './exterior.css'

type View = 'overview' | 'spawn'

function ExteriorFallback() {
  return <p role="status">The exterior preview requires WebGL 2.</p>
}

class ExteriorBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() { return this.state.failed ? <ExteriorFallback /> : this.props.children }
}

function ExteriorArchitecture() {
  const get = useThree(state => state.get)
  useLayoutEffect(() => {
    const { scene, invalidate } = get()
    const { zone, dispose } = buildExterior()
    scene.add(zone)
    invalidate()
    return () => {
      scene.remove(zone)
      dispose()
    }
  }, [get])
  return null
}

function ExteriorCamera({ view }: { view: View }) {
  const get = useThree(state => state.get)
  const aspect = useThree(({ size }) => size.width / size.height)

  useLayoutEffect(() => {
    const { camera, gl, invalidate } = get()
    if (!(camera instanceof PerspectiveCamera) || !Number.isFinite(aspect) || aspect <= 0) return
    if (view === 'spawn') {
      const { spawn } = exteriorLayout
      const playerView = createPlayerView()
      playerView.prepare(spawn, 'first-person', { yaw: spawn.yaw, pitch: 0, orbitDistance: 0 })
      playerView.apply(camera, new Vector3(), 'first-person', 0)
      invalidate()
      return
    }

    camera.fov = 44
    camera.near = 0.2
    camera.updateProjectionMatrix()
    const { building, plaza, skylight } = exteriorLayout
    const target = new Vector3(0, skylight.crest / 4, (building.z[0] + plaza.z[1]) / 2)
    const direction = new Vector3(0.62, 0.49, 1).normalize()
    const right = new Vector3(0, 1, 0).cross(direction).normalize()
    const up = new Vector3().crossVectors(direction, right)
    const vertical = Math.tan(MathUtils.degToRad(camera.fov / 2)) * 0.88
    const horizontal = vertical * aspect
    // Fit the site in perspective, centring its projected extents on wide and tall screens.
    let left = Infinity, bottom = Infinity, rightmost = -Infinity, top = -Infinity
    const corner = new Vector3()
    const bounds = [{ ...building, y: [0, skylight.crest] }, { ...plaza, y: [0] }]
    for (const { x: xs, y: ys, z: zs } of bounds) {
      for (const x of xs) {
        for (const y of ys) {
          for (const z of zs) {
            corner.set(x, y, z).sub(target)
            const depth = corner.dot(direction)
            const u = corner.dot(right), v = corner.dot(up)
            left = Math.min(left, u - depth * horizontal)
            rightmost = Math.max(rightmost, u + depth * horizontal)
            bottom = Math.min(bottom, v - depth * vertical)
            top = Math.max(top, v + depth * vertical)
          }
        }
      }
    }
    const distance = Math.max((rightmost - left) / (2 * horizontal), (top - bottom) / (2 * vertical))
    target.addScaledVector(right, (left + rightmost) / 2).addScaledVector(up, (bottom + top) / 2)
    camera.position.copy(target).addScaledVector(direction, distance)
    const controls = new OrbitControls(camera, gl.domElement)
    controls.target.copy(target)
    controls.enablePan = false
    controls.minDistance = 104
    controls.maxDistance = Math.max(440, distance * 1.2)
    controls.minPolarAngle = 0.2
    controls.maxPolarAngle = Math.PI / 2 - 0.05
    controls.update()
    const wake = () => invalidate()
    controls.addEventListener('change', wake)
    invalidate()
    return () => {
      controls.removeEventListener('change', wake)
      controls.dispose()
    }
  }, [aspect, get, view])
  return null
}

export default function MallExterior() {
  const [view, setView] = useState<View>('overview')

  return (
    <section className="exterior-view" aria-labelledby="exterior-title">
      <div className="exterior-header">
        <h1 id="exterior-title">Mall Exterior</h1>
        <div className="exterior-views" role="group" aria-label="Exterior viewpoint">
          <button type="button" aria-pressed={view === 'overview'} onClick={() => setView('overview')}>Overview</button>
          <button type="button" aria-pressed={view === 'spawn'} onClick={() => setView('spawn')}>Spawn view</button>
        </div>
      </div>
      <div className="exterior-stage" data-view={view} role="region"
        aria-label={view === 'overview' ? 'Mall exterior overview' : 'Entrance viewed from the exterior spawn'}>
        <ExteriorBoundary>
          <Canvas shadows="percentage" frameloop="demand" dpr={[1, 1.5]} camera={{ far: 2000 }}
            gl={{ toneMapping: NeutralToneMapping, toneMappingExposure: 1 }} fallback={<ExteriorFallback />}>
            <color attach="background" args={['#d6d8d4']} />
            <fog attach="fog" args={['#d6d8d4', 320, 800]} />
            <mesh rotation-x={-Math.PI / 2} position-y={-0.25} receiveShadow>
              <planeGeometry args={[2400, 2400]} />
              <meshStandardMaterial color="#c1bcb1" roughness={1} />
            </mesh>
            <hemisphereLight args={['#e1ecf3', '#a29482', 1.15]} />
            <directionalLight castShadow position={[-72, 100, 74]} intensity={2.25} color="#fff0da"
              shadow-camera-left={-95} shadow-camera-right={95} shadow-camera-top={80} shadow-camera-bottom={-80}
              shadow-camera-near={1} shadow-camera-far={250} shadow-mapSize={[2048, 2048]}
              shadow-normalBias={0.06} shadow-bias={-0.0002} shadow-autoUpdate={false} shadow-needsUpdate />
            <ExteriorArchitecture />
            <ExteriorCamera view={view} />
          </Canvas>
        </ExteriorBoundary>
      </div>
      <div className="exterior-caption">
        <p>{view === 'overview' ? 'Drag to orbit · Scroll or pinch to zoom' : 'Fixed eye-level view · Facing north'}</p>
        <p>Architectural greybox · Inner entrance closed</p>
      </div>
    </section>
  )
}
