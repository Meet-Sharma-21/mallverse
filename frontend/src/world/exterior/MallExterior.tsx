import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Component, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { DirectionalLight, MathUtils, NeutralToneMapping, PerspectiveCamera, Vector3 } from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { characterLayer, createPlayerLook, createPlayerView, type PlayerPerspective } from '../../player/playerCamera'
import { PlayerCharacter } from '../../player/PlayerCharacter'
import { PlayerMovementControls } from '../../player/PlayerMovementControls'
import { PlayerTouchControls } from '../../player/PlayerTouchControls'
import { nexTechCharacterUrl, useCharacterAsset } from '../../player/characterAsset'
import { createPlayerLocomotion } from '../../player/playerLocomotion'
import { ExteriorPlayerCamera } from './ExteriorPlayerCamera'
import { exteriorLightingName, exteriorZoneName, readExteriorBoundaries } from './exteriorBoundaries'
import { loadExteriorDaylight, sunlightPosition } from './daylight'
import { buildExterior } from './architecture'
import { exteriorLayout } from './layout'
import './exterior.css'

type Preview = 'overview' | 'spawn'
type View = Preview | PlayerPerspective

const labels = {
  overview: 'Overview',
  spawn: 'Spawn view',
  'first-person': 'First Person',
  'third-person': 'Third Person',
} as const satisfies Record<View, string>

function movementBounds(scene: Parameters<typeof readExteriorBoundaries>[0]) {
  return readExteriorBoundaries(scene)?.player
}

function ExteriorFallback() {
  return <p role="status">The exterior preview requires WebGL 2.</p>
}

class ExteriorBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() { return this.state.failed ? <ExteriorFallback /> : this.props.children }
}

function ExteriorArchitecture({ player }: { player: ReturnType<typeof createPlayerLocomotion> }) {
  const activeDoors = useRef<ReturnType<typeof buildExterior>['doors'] | null>(null)
  const get = useThree(state => state.get)
  useLayoutEffect(() => {
    const { scene, gl, invalidate } = get()
    const { zone, doors, dispose } = buildExterior(Math.min(4, gl.capabilities.getMaxAnisotropy()) || 1, invalidate, () => {
      const sun = scene.getObjectByName(exteriorLightingName)?.children.find(light => light instanceof DirectionalLight)
      if (sun instanceof DirectionalLight) sun.shadow.needsUpdate = true
    })
    const releaseDaylight = loadExteriorDaylight(scene, gl, invalidate)
    scene.add(zone)
    activeDoors.current = doors
    invalidate()
    return () => {
      activeDoors.current = null
      releaseDaylight()
      scene.remove(zone)
      dispose()
    }
  }, [get])
  // Mounted before movement, so this -3 callback updates the live bounds first.
  useFrame((_, delta) => activeDoors.current?.update(player.transform, delta), -3)
  return null
}

function ExteriorCamera({ view }: { view: Preview }) {
  const get = useThree(state => state.get)
  const aspect = useThree(({ size }) => size.width / size.height)

  useLayoutEffect(() => {
    const { camera, gl, invalidate } = get()
    if (!(camera instanceof PerspectiveCamera) || !Number.isFinite(aspect) || aspect <= 0) return
    camera.layers.disable(characterLayer)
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
  const [player] = useState(() => createPlayerLocomotion(exteriorLayout.spawn))
  const [look] = useState(() => createPlayerLook(exteriorLayout.spawn.yaw))
  const touchControls = useRef<HTMLDivElement>(null)
  const playable = view === 'first-person' || view === 'third-person'
  const [visited, setVisited] = useState(false)
  const character = useCharacterAsset(visited ? nexTechCharacterUrl : null)

  useEffect(() => {
    function switchPerspective(event: KeyboardEvent) {
      if (event.code !== 'KeyV' || event.repeat || event.defaultPrevented || event.isComposing ||
        event.metaKey || event.ctrlKey || event.altKey) return
      if (event.target instanceof HTMLElement &&
        (event.target.isContentEditable || event.target.closest('input, select, textarea, button'))) return
      setVisited(true)
      setView(value => value === 'third-person' ? 'first-person' : 'third-person')
    }
    window.addEventListener('keydown', switchPerspective)
    return () => window.removeEventListener('keydown', switchPerspective)
  }, [])

  return (
    <section className="exterior-view" aria-labelledby="exterior-title">
      <div className="exterior-header">
        <h1 id="exterior-title">Mall Exterior</h1>
        <div className="exterior-views" role="group" aria-label="Exterior viewpoint">
          {(Object.keys(labels) as View[]).map(mode => (
            <button key={mode} type="button" aria-pressed={view === mode} onClick={event => {
              setView(mode)
              if (mode === 'first-person' || mode === 'third-person') {
                setVisited(true)
                if (event.detail > 0) event.currentTarget.blur()
              }
            }}>{labels[mode]}</button>
          ))}
        </div>
      </div>
      <div className="exterior-stage" data-view={view} role="region"
        aria-label={playable ? 'Playable mall exterior' : view === 'overview' ? 'Mall exterior overview' : 'Entrance viewed from the exterior spawn'}>
        <ExteriorBoundary>
          <Canvas shadows="percentage" frameloop="demand" dpr={[1, 1.5]} camera={{ far: 2000 }}
            gl={{ toneMapping: NeutralToneMapping, toneMappingExposure: 1.04 }} fallback={<ExteriorFallback />}>
            <color attach="background" args={['#b7c5d2']} />
            <fog attach="fog" args={['#b7c5d2', 180, 680]} />
            <mesh rotation-x={-Math.PI / 2} position-y={-0.25} receiveShadow>
              <planeGeometry args={[2400, 2400]} />
              <meshStandardMaterial color="#c1bcb1" roughness={1} />
            </mesh>
            <hemisphereLight args={['#dfebf4', '#ae9e8b', 0.55]} />
            <group name={exteriorLightingName}>
              <directionalLight castShadow position={sunlightPosition} intensity={2.65} color="#fff1df"
                shadow-camera-left={-80} shadow-camera-right={103} shadow-camera-top={77} shadow-camera-bottom={-80}
                shadow-camera-near={46} shadow-camera-far={235} shadow-mapSize={[2048, 2048]}
                shadow-radius={1.15} shadow-normalBias={0.065} shadow-bias={-0.00034} shadow-autoUpdate={false} shadow-needsUpdate />
            </group>
            <ExteriorArchitecture player={player} />
            {playable ? <>
              <PlayerMovementControls key={view} player={player} look={look} enabled perspective={view}
                readBoundaries={movementBounds} touchControls={touchControls} />
              <ExteriorPlayerCamera player={player.transform} look={look} perspective={view} />
              {character?.asset && <PlayerCharacter asset={character.asset} player={player}
                roomName={exteriorZoneName} lightingName={exteriorLightingName} />}
            </> : <ExteriorCamera view={view} />}
          </Canvas>
        </ExteriorBoundary>
        <PlayerTouchControls controlsRef={touchControls} enabled={playable} />
      </div>
      <div className="exterior-caption">
        {playable ? <p>Drag to look{view === 'third-person' && ' · Scroll or pinch to zoom'} · V switches perspective
          <span className="zone-keyboard-help"> · WASD or arrows to move · Shift to sprint</span>
          <span className="zone-touch-help"> · Use the joystick to move · Hold Sprint to run</span>
        </p> : <p>{view === 'overview' ? 'Drag to orbit · Scroll or pinch to zoom' : 'Fixed eye-level view · Facing north'}</p>}
        <p>Architectural greybox · Inner entrance closed</p>
      </div>
      {playable && character?.failed && <p role="status">Character unavailable. Movement and camera controls are active.</p>}
    </section>
  )
}
