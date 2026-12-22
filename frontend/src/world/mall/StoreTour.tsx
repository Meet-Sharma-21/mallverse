import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { MathUtils, PerspectiveCamera, Quaternion } from 'three'
import { useMallDirectory } from '../../commerce/useMallDirectory'
import { useCommerce } from '../../commerce/useCommerce'
import { characterLayer, type PlayerPerspective } from '../../player/playerCamera'
import { atriumDirectoryStores, atriumFloorIdentificationSigns, atriumLayout, type DirectoryStoreRecord } from '../atrium/layout'
import { nexTechEntrance } from './nextechPortal'
import { frameStore, galleryFlight, insideCourt, showroomArrival } from './storeFlight'
import './storeTour.css'

export type TourRequest = { store: DirectoryStoreRecord; mode: 'browse' | 'visit' | 'return' }
type Change = (request: TourRequest) => void
const bearing = ({ entrance: [x, z] }: DirectoryStoreRecord) => Math.atan2(x, z) + (x < 0 && z < 0 ? 2 * Math.PI : 0)
const levels = atriumFloorIdentificationSigns.map(floor => ({
  ...floor, stores: atriumDirectoryStores.filter(store => store.level === floor.code).sort((a, b) => bearing(b) - bearing(a)),
}))

export function TourControls({ request, settled, change, menuOpen, shopReady, shopStatus }: {
  request: TourRequest
  settled: boolean
  change: Change
  menuOpen: boolean
  shopReady: boolean
  shopStatus: string
}) {
  const directory = useMallDirectory()
  const { state } = useCommerce()
  const { store, mode } = request
  const entry = directory.entries.find(item => item.spatial === store)
  const name = entry?.match !== 'conflict' && entry?.commercial ? entry.commercial.name : store.name
  const showroom = entry?.showroom && entry.match !== 'matched-planned'
  const floor = levels[store.floorIndex]
  const index = floor.stores.indexOf(store)
  const start = useRef<number | null>(null)
  const region = useRef<HTMLElement>(null)
  const status = entry?.match === 'conflict' ? 'Directory unavailable'
    : showroom ? (entry.match === 'matched-active' && !state.isStale ? 'Open' : 'Local showroom')
    : store.status === 'coming-soon' ? 'Opening soon' : 'Planned'

  useLayoutEffect(() => { region.current?.focus({ preventScroll: true }) }, [])
  function step(offset: number) {
    if (mode !== 'browse') return
    const stops = floor.stores
    change({ store: stops[(index + offset + stops.length) % stops.length], mode })
  }

  useEffect(() => {
    if (menuOpen) return
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key === 'Escape') change({ store, mode: 'return' })
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault()
        step(event.key === 'ArrowLeft' ? -1 : 1)
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })

  return <section className="store-tour" aria-label="Explore stores" tabIndex={-1} ref={region}
    data-mode={mode} data-settled={settled} inert={mode !== 'browse'}
    onPointerDown={event => {
      start.current = (event.target as Element).closest('button') ? null : event.clientX
    }}
    onPointerUp={event => {
      const x = start.current
      start.current = null
      if (x !== null && Math.abs(event.clientX - x) > 55) step(x > event.clientX ? 1 : -1)
    }}>
    <button className="tour-close" aria-label="Close Explore" onClick={() => change({ store, mode: 'return' })}>
      <span aria-hidden="true">×</span> Resume walk
    </button>
    <div className="tour-floors" role="group" aria-label="Mall floors">
      {levels.map(level => <button key={level.code} type="button" aria-pressed={floor === level}
        aria-label={level.level ? 'Level ' + level.level : 'Ground floor'}
        onClick={() => {
          if (floor !== level) change({ mode: 'browse', store: level.stores[index] ?? level.stores[0] })
        }}>
        {level.code}
      </button>)}
    </div>
    <div className="tour-caption">
      <button aria-label="Previous store" onClick={() => step(-1)}>
        <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><path d="m15 4-8 8 8 8" /></svg>
      </button>
      <div aria-live="polite" aria-atomic="true">
        <span>{store.category} · {showroom ? status : floor.code} · {index + 1} / {floor.stores.length}</span>
        <h2>{name}</h2>
        {showroom && shopReady
          ? <button className="tour-visit" disabled={!settled} onClick={() => change({ store, mode: 'visit' })}>
            Visit {name} <span aria-hidden="true">→</span>
          </button>
          : <p>{showroom && !shopReady ? shopStatus || 'Preparing showroom…' : status}</p>}
      </div>
      <button aria-label="Next store" onClick={() => step(1)}>
        <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 4 8 8-8 8" /></svg>
      </button>
    </div>
  </section>
}

type Arrival = ReturnType<typeof showroomArrival>
type Flight = {
  from: PerspectiveCamera
  to: PerspectiveCamera
  path?: ReturnType<typeof galleryFlight>
  arrival?: Arrival
  rotation: Quaternion
  elapsed: number
  duration: number
  dissolve: boolean
}

function applyLens(camera: PerspectiveCamera, shot: PerspectiveCamera) {
  camera.position.copy(shot.position)
  camera.quaternion.copy(shot.quaternion)
  camera.fov = shot.fov
  camera.near = shot.near
  camera.layers.mask = shot.layers.mask
  camera.updateProjectionMatrix()
  camera.updateMatrixWorld(true)
}

export function TourCamera({ request, perspective, reducedMotion, onLight, onRest, onExit }: {
  request: TourRequest
  perspective: PlayerPerspective
  reducedMotion: boolean
  onLight: (opacity: number) => void
  onRest: (request: TourRequest) => void
  onExit: (arrival?: Arrival) => void
}) {
  const get = useThree(state => state.get)
  const portrait = useThree(state => state.size.width < state.size.height)
  const saved = useRef<PerspectiveCamera | null>(null)
  const flight = useRef<Flight | null>(null)
  const { store, mode } = request
  const height = atriumLayout.building.levels[store.floorIndex]
  useLayoutEffect(() => {
    const { camera, invalidate } = get()
    if (!(camera instanceof PerspectiveCamera)) return
    saved.current = camera.clone()
    camera.layers.disable(characterLayer)
    return () => {
      if (saved.current) applyLens(camera, saved.current)
      onLight(0)
      invalidate()
    }
  }, [get, onLight])

  useLayoutEffect(() => {
    const { camera, invalidate } = get()
    const original = saved.current
    if (!original || !(camera instanceof PerspectiveCamera)) return
    const from = camera.clone()
    const arrival = mode === 'visit' ? showroomArrival(nexTechEntrance, perspective) : undefined
    const to = mode === 'return' ? original : arrival?.shot ?? frameStore(store, height, portrait)
    // Outside the open atrium there may be walls or a low ceiling between
    // the player and the gallery. Use a short light dissolve for that seam.
    const interruptedVisit = mode === 'return' && from.position.x < nexTechEntrance[0] + 1
    const dissolve = interruptedVisit || (!insideCourt(original.position) &&
      (mode === 'return' || original.position.equals(from.position)))
    const path = dissolve || arrival ? undefined : galleryFlight(from.position, to.position)
    const duration = dissolve ? 0.56 : arrival ? 1.35 : MathUtils.clamp((path?.getLength() ?? 0) / 21, 0.8, 2.15)
    onLight(0)
    flight.current = { from, to, arrival, rotation: new Quaternion(), elapsed: 0, duration, path, dissolve }
    invalidate()
  }, [get, mode, store, height, portrait, perspective, reducedMotion, onLight, request])

  useFrame(({ camera, invalidate }, delta) => {
    const move = flight.current
    if (!move || !(camera instanceof PerspectiveCamera)) return
    move.elapsed += Math.min(0.05, delta)
    const t = reducedMotion ? 1 : MathUtils.smoothstep(move.elapsed, 0, move.duration)
    const { from, to, arrival, path, dissolve } = move
    if (dissolve) onLight(Math.min(1, Math.sin(t * Math.PI) * 1.25))
    const blend = dissolve ? Number(t >= 0.5) : t
    if (path) path.getPointAt(t, camera.position)
    else camera.position.lerpVectors(from.position, to.position, blend)
    move.rotation.slerpQuaternions(from.quaternion, to.quaternion, blend)
    if (path && mode === 'browse') {
      // Look around the corner towards the new window while crossing the
      // court. Limit the correction for opposing or interrupted turns.
      const [x, z] = store.entrance
      const rise = MathUtils.clamp((to.position.y - camera.position.y) * 0.42, -4, 4)
      camera.lookAt(x, camera.position.y - 0.87 + rise, z)
      const angle = camera.quaternion.angleTo(move.rotation)
      const track = MathUtils.smoothstep(t, 0, 0.48) * (1 - MathUtils.smoothstep(angle, 1.65, 2.95))
      camera.quaternion.slerp(move.rotation, 1 - track)
    } else camera.quaternion.copy(move.rotation)
    camera.fov = MathUtils.lerp(from.fov, to.fov, blend) + (path ? 8 * Math.sin(Math.PI * t) : 0)
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld(true)
    if (t === 1) {
      flight.current = null
      if (mode === 'browse') onRest(request)
      else {
        if (arrival && saved.current) {
          to.layers.mask = saved.current.layers.mask
          saved.current = to
        }
        applyLens(camera, to)
        onExit(arrival)
      }
    }
    invalidate()
  }, -1)

  // A shallow pool of champagne light on the selected threshold. The
  // single transparent plane uses depth testing and no shadow pass.
  const [x, z] = store.entrance
  const yaw = store.faces === 'east' ? Math.PI / 2 : store.faces === 'west' ? -Math.PI / 2 : 0
  return mode === 'browse' && <group position={[x, height + 0.032, z]} rotation-y={yaw}>
    <mesh rotation-x={-Math.PI / 2} position-z={1.85}>
      <planeGeometry args={[6.6, 3.6]} />
      <shaderMaterial transparent depthWrite={false}
        vertexShader={`varying vec2 vUv;
          void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`}
        fragmentShader={`varying vec2 vUv;
          void main(){
            float edge = 1.-smoothstep(.27,.49,abs(vUv.x-.5));
            float lit = pow(vUv.y,3.)*.48 + smoothstep(.973,.99,vUv.y)*.5;
            gl_FragColor=vec4(1.,.82,.53,edge*lit);
          }`} />
    </mesh>
  </group>
}
