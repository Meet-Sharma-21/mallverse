import { Canvas, useFrame, useThree } from '@react-three/fiber'
import {
  Component, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type MutableRefObject, type ReactNode,
} from 'react'
import {
  Box3, Color, DirectionalLight, Fog, Frustum, Group, HemisphereLight, MathUtils, Matrix4, Mesh,
  NeutralToneMapping, Texture, Vector3, type Object3D,
} from 'three'
import { characterLayer, createPlayerLook, type PlayerLook, type PlayerPerspective, type PlayerTransform } from '../../player/playerCamera'
import { PlayerCharacter } from '../../player/PlayerCharacter'
import { PlayerMovementControls } from '../../player/PlayerMovementControls'
import { PlayerTouchControls } from '../../player/PlayerTouchControls'
import { nexTechCharacterUrl, useCharacterAsset } from '../../player/characterAsset'
import { createPlayerLocomotion } from '../../player/playerLocomotion'
import { buildAtrium } from '../atrium/architecture'
import { createAtriumBoundaries } from '../atrium/atriumBoundaries'
import { createAtriumEnvironment } from '../atrium/environment'
import { createAtriumSky } from '../atrium/lighting'
import { createAtriumSigns } from '../atrium/signage'
import { buildExterior } from '../exterior/architecture'
import { loadExteriorDaylight, sunlightPosition } from '../exterior/daylight'
import { readExteriorBoundaries } from '../exterior/exteriorBoundaries'
import { exteriorLayout } from '../exterior/layout'
import { MallPlayerCamera } from './MallPlayerCamera'
import { createPortalProbeBlend, createPortalSky, lightingTransition } from './portalLighting'
import { useCommerce } from '../../commerce/index.ts'
import ProductViewer from '../../products/ProductViewer'
import type { ProductDefinition } from '../../products/types'
import type { ProductSelection } from '../nextech/productSelection'
import type { ConnectedShop } from './ConnectedNexTech'
import { inNexTech, nexTechEntrance, nexTechGate } from './nextechPortal'
import { MallProductPicking } from './MallProductPicking'
import { MallProductApproach, type MallInspectionPhase } from './MallProductApproach'
import { MallProductStudio, StudioControls } from './MallProductStudio'
import { createStudioSession } from './studioSession'
import './mall.css'

const ConnectedNexTech = lazy(() => import('./ConnectedNexTech'))
type MallZone = 'exterior' | 'vestibule' | 'atrium' | 'nextech'

const worldRootName = 'MallVerse connected world'
const unifiedLightingName = 'Unified lighting'

const portalFrustumBox = new Box3(new Vector3(-4.4, 0, 39.6), new Vector3(4.4, 3.9, 45.5))
const shopFrontageFrustumBox = new Box3(new Vector3(-30.24, 0, -29.25), new Vector3(-29.8, 4.7, -10.75))
const exteriorShellFrustumBox = new Box3(new Vector3(-12.5, 0, 38.0), new Vector3(12.5, 5.8, 46.5))
const scratchFrustum = new Frustum()
const scratchProjScreen = new Matrix4()
const exteriorSkyColor = new Color('#b7c5d2')
const exteriorHemiSky = new Color('#dfebf4')
const exteriorHemiGround = new Color('#ae9e8b')
const atriumHemiSky = new Color('#e9f1fa')
const atriumHemiGround = new Color('#a89b8a')

const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)')
function subscribeMotion(listener: () => void) {
  motionPreference.addEventListener('change', listener)
  return () => motionPreference.removeEventListener('change', listener)
}
function subscribeVisibility(listener: () => void) {
  document.addEventListener('visibilitychange', listener)
  return () => document.removeEventListener('visibilitychange', listener)
}

function MallFallback() {
  return <p role="status">The connected MallVerse experience requires WebGL 2.</p>
}

class MallErrorBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() { return this.state.failed ? <MallFallback /> : this.props.children }
}

class ShopLoadBoundary extends Component<{ onError: () => void; children: ReactNode }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch() { this.props.onError() }
  render() { return this.state.failed ? null : this.props.children }
}

type WorldRuntime = {
  player: ReturnType<typeof createPlayerLocomotion>
  animateWater: boolean
  characterModel?: Object3D
  onAtriumReady: () => void
  onZoneChange: (zone: MallZone) => void
  onPrepareShop: () => void
  paused: boolean
  reflectionDirtyRef: MutableRefObject<(() => void) | null>
  doorRevisionRef: MutableRefObject<number>
  atriumReadyRef: MutableRefObject<boolean>
}

function ConnectedWorld({
  player,
  animateWater,
  characterModel,
  onAtriumReady,
  onZoneChange,
  onPrepareShop,
  paused,
  reflectionDirtyRef,
  doorRevisionRef,
  atriumReadyRef,
}: WorldRuntime) {
  const get = useThree(state => state.get)
  const doorsRef = useRef<ReturnType<typeof buildExterior>['doors'] | null>(null)
  const syncVisualsRef = useRef<((force?: boolean) => void) | null>(null)
  const updateWaterRef = useRef<((elapsed: number) => void) | null>(null)
  const atriumVisibleRef = useRef(true)
  const elapsedRef = useRef(0.4)
  const prepareShop = useRef(false)
  const prepareMaterialsRef = useRef<((group: Object3D) => void) | null>(null)

  const extSunRef = useRef<DirectionalLight | null>(null)
  const intSunRef = useRef<DirectionalLight | null>(null)
  const intFillRef = useRef<DirectionalLight | null>(null)
  const hemiRef = useRef<HemisphereLight | null>(null)

  useLayoutEffect(() => {
    const { scene, gl, camera, invalidate } = get()
    const extSun = extSunRef.current
    const intSun = intSunRef.current
    const intFill = intFillRef.current
    const hemi = hemiRef.current
    extSun?.shadow.camera.layers.enable(characterLayer)
    intSun?.shadow.camera.layers.enable(characterLayer)
    let mounted = true
    const anisotropy = Math.min(4, gl.capabilities.getMaxAnisotropy()) || 1

    const root = new Group()
    root.name = worldRootName
    scene.add(root)

    const prevBg = scene.background
    const prevFog = scene.fog
    const prevEnv = scene.environment
    const prevEnvIntensity = scene.environmentIntensity
    const prevExposure = gl.toneMappingExposure
    const prevShadowAuto = gl.shadowMap.autoUpdate
    gl.shadowMap.autoUpdate = false
    const exteriorFog = new Fog('#b7c5d2', 180, 680)

    let exteriorEnvTex: Texture | null = null
    let reflectorEnabled = true
    // Keep both shadow slots and the fog variant stable while crossing the portal.
    // Only an illuminated light needs a fresh map.
    let exteriorShadowActive = false
    let atriumShadowActive = false
    let shadowNeedsRefresh = true
    let lastShadowRefresh = -Infinity
    let shadowTimer: number | undefined
    let lastPlayerX = player.transform.position[0]
    let lastPlayerZ = player.transform.position[2]
    let lastPlayerYaw = player.transform.yaw
    let lastDoorRev = -1

    const refreshExteriorShadows = () => {
      if (extSun?.castShadow) shadowNeedsRefresh = true
    }

    const probes = createPortalProbeBlend()
    const exterior = buildExterior(anisotropy, invalidate, refreshExteriorShadows, {
      connectedPortal: true,
      onVegetationReady: () => probes.prepare(exterior.zone),
    })
    root.add(exterior.zone)
    doorsRef.current = exterior.doors

    const atriumSky = createAtriumSky()
    const sky = createPortalSky(atriumSky)
    prepareMaterialsRef.current = probes.prepare
    root.add(sky.mesh)
    probes.prepare(exterior.zone)
    scene.background = exteriorSkyColor
    const atriumEnv = createAtriumEnvironment(gl, scene, invalidate, { applyOnCapture: false })

    let markReflectionDirty: (() => void) | null = null
    let settledNotified = false
    let preparationFrame = 0
    let settleTimer: number | undefined
    let settleDeadline = Infinity

    const captureAtriumProbe = () => {
      if (!mounted) return
      atriumEnv.capture(() => {
        const savedBg = scene.background
        const savedFog = scene.fog
        const savedSkyVisible = sky.mesh.visible
        const savedExtVis = exterior.zone.visible
        const shopGroup = scene.getObjectByName('Connected NexTech')
        const savedShopVis = shopGroup?.visible
        const savedAtrVis = atrium.group.visible
        const savedExtInt = extSun?.intensity ?? 0
        const savedIntInt = intSun?.intensity ?? 0
        const savedFillInt = intFill?.intensity ?? 0
        const savedHemiInt = hemi?.intensity ?? 0.48
        const savedHemiSky = hemi?.color.clone()
        const savedHemiGnd = hemi?.groundColor.clone()
        const savedShadows = gl.shadowMap.autoUpdate
        const savedShadowRefresh = gl.shadowMap.needsUpdate

        gl.shadowMap.autoUpdate = false
        gl.shadowMap.needsUpdate = false
        sky.mesh.visible = false
        scene.background = atriumSky
        scene.fog = null
        exterior.zone.visible = false
        if (shopGroup) shopGroup.visible = false
        atrium.group.visible = true
        if (extSun) extSun.intensity = 0
        if (intSun) intSun.intensity = 2.30
        if (intFill) intFill.intensity = 0.14
        if (hemi) {
          hemi.color.copy(atriumHemiSky)
          hemi.groundColor.copy(atriumHemiGround)
          hemi.intensity = 0.48
        }

        return () => {
          sky.mesh.visible = savedSkyVisible
          scene.background = savedBg
          scene.fog = savedFog
          exterior.zone.visible = savedExtVis
          if (shopGroup && savedShopVis !== undefined) shopGroup.visible = savedShopVis
          atrium.group.visible = savedAtrVis
          if (extSun) extSun.intensity = savedExtInt
          if (intSun) intSun.intensity = savedIntInt
          if (intFill) intFill.intensity = savedFillInt
          if (hemi) {
            if (savedHemiSky) hemi.color.copy(savedHemiSky)
            if (savedHemiGnd) hemi.groundColor.copy(savedHemiGnd)
            hemi.intensity = savedHemiInt
          }
          gl.shadowMap.autoUpdate = savedShadows
          gl.shadowMap.needsUpdate = savedShadowRefresh
        }
      })
    }

    const releaseGate = () => {
      if (!mounted || settledNotified) return
      settledNotified = true
      atriumReadyRef.current = true
      onAtriumReady()
      invalidate()
    }

    const prepareAtrium = () => {
      // Upload settled textures in small batches, then schedule the cube
      // capture and shader preparation on separate frames before opening.
      const textures = new Set<Texture>()
      atrium.group.traverse(object => {
        if (!(object instanceof Mesh)) return
        const materials = Array.isArray(object.material) ? object.material : [object.material]
        for (const material of materials) {
          for (const value of Object.values(material)) {
            if (value instanceof Texture && !value.isRenderTargetTexture) textures.add(value)
          }
        }
      })
      const pending = textures.values()
      const upload = () => {
        try {
          for (let i = 0; i < 3; i++) {
            const next = pending.next()
            if (next.done) {
              preparationFrame = window.requestAnimationFrame(capture)
              return
            }
            gl.initTexture(next.value)
          }
          preparationFrame = window.requestAnimationFrame(upload)
        } catch {
          releaseGate()
        }
      }
      const capture = () => {
        // A slow optional asset may settle after the readiness timeout.
        const z = player.transform.position[2]
        if (settledNotified && z < 48 && z > 34 && player.speed > 0.05) {
          preparationFrame = window.requestAnimationFrame(capture)
          return
        }
        try {
          captureAtriumProbe()
          markReflectionDirty?.()
          shadowNeedsRefresh = true
          syncVisuals()
          invalidate()
          preparationFrame = window.requestAnimationFrame(() => {
            void gl.compileAsync(root, camera, scene).then(releaseGate, releaseGate)
          })
        } catch {
          releaseGate()
        }
      }
      preparationFrame = window.requestAnimationFrame(upload)
    }

    const atrium = buildAtrium(
      anisotropy,
      () => {
        if (!mounted) return
        probes.prepare(atrium.group)
        markReflectionDirty?.()
        if (intSun?.castShadow) shadowNeedsRefresh = true
        invalidate()
      },
      {
        connectedPortal: true,
        connectedNexTech: true,
        reflectionOptions: {
          maxWidth: 512,
          maxHeight: 340,
          minIntervalMs: 32,
          motionBudget: { maxWidth: 448, maxHeight: 300, intervalMs: 40 },
          isEnabled: () => reflectorEnabled,
          onDeferredFrame: delay => {
            const deadline = performance.now() + delay
            if (deadline >= settleDeadline) return
            window.clearTimeout(settleTimer)
            settleDeadline = deadline
            settleTimer = window.setTimeout(() => {
              settleTimer = undefined
              settleDeadline = Infinity
              if (mounted && reflectorEnabled) invalidate()
            }, Math.ceil(delay))
          },
        },
        onResourcesReady: prepareAtrium,
      },
    )
    markReflectionDirty = atrium.markReflectionDirty
    reflectionDirtyRef.current = atrium.markReflectionDirty
    updateWaterRef.current = atrium.updateFountain

    atrium.updateFountain(elapsedRef.current)
    const signs = createAtriumSigns(anisotropy, true)
    if (signs) atrium.group.add(signs.mesh)
    // The shared lantern stays present even when the portal culls the interior.
    root.add(atrium.group, atrium.lantern)
    probes.prepare(atrium.group)
    probes.prepare(atrium.lantern)

    const releaseDaylight = loadExteriorDaylight(scene, gl, invalidate, {
      onSkyReady: texture => {
        if (!mounted) return
        sky.setExterior(texture)
        syncVisuals()
      },
      onEnvironmentReady: texture => {
        if (!mounted) return
        exteriorEnvTex = texture
        syncVisuals()
      },
    })

    const lastView = new Matrix4()
    const lastProjection = new Matrix4()
    let lastLightingZ = NaN
    const syncVisuals = (force = true) => {
      if (!mounted) return
      camera.updateMatrixWorld()
      const lightingZ = player.transform.position[2]
      if (force || lastLightingZ !== lightingZ || !lastView.equals(camera.matrixWorld) || !lastProjection.equals(camera.projectionMatrix)) {
        lastLightingZ = lightingZ
        lastView.copy(camera.matrixWorld)
        lastProjection.copy(camera.projectionMatrix)
        scratchProjScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
        scratchFrustum.setFromProjectionMatrix(scratchProjScreen)

        const camZ = camera.position.z
        const camY = camera.position.y
        const portalVisible = scratchFrustum.intersectsBox(portalFrustumBox)
        const vestibuleVisible = scratchFrustum.intersectsBox(exteriorShellFrustumBox)

        const showOutdoors = camZ >= 36.0 || camY >= 5.5 || portalVisible
        for (const grp of exterior.outdoorGroups) grp.visible = showOutdoors
        exterior.zone.visible = camZ >= 36.0 || camY >= 5.5 || vestibuleVisible

        // From inside the room, the atrium only contributes through the glazed
        // east storefront. Keep it in view on return and when looking backwards.
        const insideShop = camera.position.x < -30.24 && camera.position.x > -50.25 && camZ > -29.25 && camZ < -10.75
        const showAtrium = (camZ <= 47.0 || portalVisible) &&
          (!insideShop || scratchFrustum.intersectsBox(shopFrontageFrustumBox))
        if (atrium.group.visible !== showAtrium) shadowNeedsRefresh = true
        atrium.group.visible = showAtrium
        atriumVisibleRef.current = showAtrium
        reflectorEnabled = showAtrium && (camZ <= 43.0 || portalVisible)

        const interiorBlend = 1 - MathUtils.smoothstep(lightingZ, lightingTransition.inside, lightingTransition.outside)
        scene.fog = exteriorFog
        const atriumEnvTex = atriumEnv.getTexture()
        scene.environment = exteriorEnvTex ?? atriumEnvTex
        scene.environmentIntensity = 1
        probes.interior.value = atriumEnvTex ?? scene.environment

        gl.toneMappingExposure = MathUtils.lerp(1.04, 1.0, interiorBlend)

        if (hemi) {
          hemi.color.lerpColors(exteriorHemiSky, atriumHemiSky, interiorBlend)
          hemi.groundColor.lerpColors(exteriorHemiGround, atriumHemiGround, interiorBlend)
          hemi.intensity = MathUtils.lerp(0.55, 0.48, interiorBlend)
        }
        const exteriorIntensity = 2.65 * (1 - interiorBlend)
        const atriumIntensity = 2.30 * interiorBlend
        const nextExteriorActive = exteriorIntensity > 0.05
        const nextAtriumActive = atriumIntensity > 0.05
        if ((!exteriorShadowActive && nextExteriorActive) || (!atriumShadowActive && nextAtriumActive)) {
          shadowNeedsRefresh = true
        }
        exteriorShadowActive = nextExteriorActive
        atriumShadowActive = nextAtriumActive
        if (extSun) extSun.intensity = exteriorIntensity
        if (intSun) intSun.intensity = atriumIntensity
        if (intFill) intFill.intensity = 0.14 * interiorBlend
      }

      const [px, , pz] = player.transform.position
      const pyaw = player.transform.yaw
      const dRev = doorRevisionRef.current
      const movedOrDoors =
        px !== lastPlayerX ||
        pz !== lastPlayerZ ||
        pyaw !== lastPlayerYaw ||
        dRev !== lastDoorRev
      if (movedOrDoors) {
        lastPlayerX = px
        lastPlayerZ = pz
        lastPlayerYaw = pyaw
        lastDoorRev = dRev
        shadowNeedsRefresh = true
      }
      const refreshExterior = exteriorShadowActive && (shadowNeedsRefresh || extSun?.shadow.needsUpdate)
      const refreshAtrium = atriumShadowActive && (shadowNeedsRefresh || intSun?.shadow.needsUpdate)
      if (!refreshExterior && !refreshAtrium) return

      const now = performance.now()
      const delay = 42 - (now - lastShadowRefresh)
      if (delay > 0) {
        if (shadowTimer === undefined) {
          shadowTimer = window.setTimeout(() => {
            shadowTimer = undefined
            if (mounted) invalidate()
          }, Math.ceil(delay))
        }
        return
      }
      if (extSun) extSun.shadow.needsUpdate = !!refreshExterior
      if (intSun) intSun.shadow.needsUpdate = !!refreshAtrium
      gl.shadowMap.needsUpdate = true
      lastShadowRefresh = now
      shadowNeedsRefresh = false
    }

    syncVisualsRef.current = syncVisuals

    syncVisuals()
    // Optional scenery can fail to download. Open the route after a bounded
    // wait without forcing a cube capture on the crossing frame.
    const safetyTimer = window.setTimeout(releaseGate, 12000)

    invalidate()

    return () => {
      mounted = false
      window.clearTimeout(safetyTimer)
      window.cancelAnimationFrame(preparationFrame)
      prepareMaterialsRef.current = null
      reflectionDirtyRef.current = null
      if (settleTimer !== undefined) window.clearTimeout(settleTimer)
      if (shadowTimer !== undefined) window.clearTimeout(shadowTimer)
      syncVisualsRef.current = null
      doorsRef.current = null
      updateWaterRef.current = null
      root.removeFromParent()
      signs?.dispose()
      atrium.dispose()
      atriumEnv.dispose()
      sky.dispose()
      atriumSky.dispose()
      releaseDaylight()
      exterior.dispose()
      scene.background = prevBg
      scene.fog = prevFog
      scene.environment = prevEnv
      scene.environmentIntensity = prevEnvIntensity
      gl.toneMappingExposure = prevExposure
      gl.shadowMap.autoUpdate = prevShadowAuto
    }
  }, [atriumReadyRef, doorRevisionRef, get, onAtriumReady, player, reflectionDirtyRef])

  useLayoutEffect(() => {
    if (characterModel) prepareMaterialsRef.current?.(characterModel)
  }, [characterModel])

  useEffect(() => {
    if (animateWater) get().invalidate()
  }, [animateWater, get])

  useFrame(({ invalidate }, delta) => {
    if (paused) return
    if (doorsRef.current) {
      doorsRef.current.update(player.transform, delta)
      doorRevisionRef.current = doorsRef.current.revision
    }
    const [x, , z] = player.transform.position
    if (!prepareShop.current && atriumReadyRef.current && z < 24 && Math.hypot(x - nexTechEntrance[0], z - nexTechEntrance[2]) < 30) {
      prepareShop.current = true
      onPrepareShop()
    }
    onZoneChange(z > 45 ? 'exterior' : z >= 40 ? 'vestibule' : inNexTech(player.transform.position) ? 'nextech' : 'atrium')
    if (animateWater && updateWaterRef.current && atriumVisibleRef.current) {
      elapsedRef.current += Math.min(0.05, Math.max(0, delta))
      updateWaterRef.current(elapsedRef.current)
      invalidate()
    }
  }, -3)

  useFrame(() => {
    if (!paused) syncVisualsRef.current?.(false)
  }, 0)

  return (
    <>
      <mesh rotation-x={-Math.PI / 2} position-y={-0.25} receiveShadow>
        <planeGeometry args={[2400, 2400]} />
        <meshStandardMaterial color="#c1bcb1" roughness={1} />
      </mesh>
      <hemisphereLight ref={hemiRef} args={['#dfebf4', '#ae9e8b', 0.55]} />
      <group name={unifiedLightingName}>
        <directionalLight
          ref={extSunRef}
          name="exterior-sun"
          castShadow
          position={sunlightPosition}
          intensity={2.65}
          color="#fff1df"
          shadow-camera-left={-80}
          shadow-camera-right={103}
          shadow-camera-top={77}
          shadow-camera-bottom={-80}
          shadow-camera-near={46}
          shadow-camera-far={235}
          shadow-mapSize={[2048, 2048]}
          shadow-radius={1.15}
          shadow-normalBias={0.065}
          shadow-bias={-0.00034}
          shadow-autoUpdate={false}
          shadow-needsUpdate
        />
        <directionalLight
          ref={intSunRef}
          name="atrium-sun"
          castShadow
          position={[-11, 23, 9]}
          color="#fff3e0"
          intensity={0}
          shadow-mapSize={[2048, 2048]}
          shadow-intensity={0.60}
          shadow-normalBias={0.025}
          shadow-bias={-0.0002}
          shadow-radius={2.2}
          shadow-camera-left={-32}
          shadow-camera-right={32}
          shadow-camera-top={28}
          shadow-camera-bottom={-28}
          shadow-camera-near={2}
          shadow-camera-far={64}
          shadow-autoUpdate={false}
          shadow-needsUpdate
        />
        <directionalLight ref={intFillRef} position={[0, -3, 23]} color="#fff3e1" intensity={0} />
      </group>
    </>
  )
}

export default function MallExperience({ products }: { products: readonly ProductDefinition[] }) {
  const { getProductView } = useCommerce()
  const [perspective, setPerspective] = useState<PlayerPerspective>('third-person')
  const [pointerLockMode, setPointerLockMode] = useState(false)
  const [pointerLocked, setPointerLocked] = useState(false)
  const [atriumReady, setAtriumReady] = useState(false)

  const [player] = useState(() => createPlayerLocomotion(exteriorLayout.spawn))
  const [look] = useState(() => createPlayerLook(exteriorLayout.spawn.yaw))
  const [atriumBoundaries] = useState(() => createAtriumBoundaries(true))
  const sectionRef = useRef<HTMLElement>(null)
  const touchControls = useRef<HTMLDivElement>(null)
  const character = useCharacterAsset(nexTechCharacterUrl)
  const doorRevisionRef = useRef(0)
  const atriumReadyRef = useRef(false)
  const lastZoneRef = useRef<MallZone>('exterior')

  const [prepareShop, setPrepareShop] = useState(false)
  const [shop, setShop] = useState<ConnectedShop | null>(null)
  const shopRef = useRef<ConnectedShop | null>(null)
  const [shopRevision, setShopRevision] = useState(0)
  const reflectionDirtyRef = useRef<(() => void) | null>(null)
  const [shopStatus, setShopStatus] = useState('')
  const [nearby, setNearby] = useState<ReturnType<ConnectedShop['nearby']>>([])
  const [hoverName, setHoverName] = useState('')
  const [hoveredSelection, setHoveredSelection] = useState<ProductSelection | null>(null)
  const [phase, setPhase] = useState<MallInspectionPhase>('walking')
  const phaseRef = useRef<MallInspectionPhase>('walking')
  const [inspection, setInspection] = useState<{
    product: ProductDefinition; selection: ProductSelection; collection: readonly ProductDefinition[]
    studio: ReturnType<typeof createStudioSession>
  } | null>(null)
  const saved = useRef<{ player: PlayerTransform; look: PlayerLook; perspective: PlayerPerspective } | null>(null)
  const [studioFailed, setStudioFailed] = useState(false)
  const setStudioError = useCallback(() => setStudioFailed(true), [])
  const cancelButton = useRef<HTMLButtonElement>(null)

  const setInspectionPhase = useCallback((next: MallInspectionPhase) => {
    phaseRef.current = next
    setPhase(next)
  }, [])
  const pausePreparation = useCallback(() => phaseRef.current === 'inspection' || phaseRef.current === 'leaving', [])
  const handleShopReady = useCallback((ready: ConnectedShop | null) => {
    shopRef.current = ready
    setShop(ready)
  }, [])
  const handleShopChanged = useCallback(() => {
    reflectionDirtyRef.current?.()
    setShopRevision(value => value + 1)
  }, [])
  const handleShopError = useCallback(() => setShopStatus('NexTech could not open. Switch experiences to try again.'), [])
  const handlePrepareShop = useCallback(() => setPrepareShop(true), [])
  const handleHover = useCallback((selection: ProductSelection | null) => {
    setHoveredSelection(selection)
    setHoverName(selection ? shopRef.current?.displays.get(selection.displayLocationId)?.product.name ?? '' : '')
  }, [])
  const handleNearby = useCallback((list: ReturnType<ConnectedShop['nearby']>) => {
    setNearby(previous => previous.length === list.length && previous.every((item, index) => item === list[index]) ? previous : list)
  }, [])
  const selectProduct = useCallback((selection: ProductSelection) => {
    if (phaseRef.current !== 'walking') return
    const display = shopRef.current?.displays.get(selection.displayLocationId)
    if (!display || display.selection !== selection) return
    saved.current = {
      player: { position: [...player.transform.position], yaw: player.transform.yaw },
      look: { ...look.read() }, perspective,
    }
    player.stop()
    setHoveredSelection(null)
    setHoverName('')
    setStudioFailed(false)
    setInspection({ product: display.product, selection, collection: products, studio: createStudioSession() })
    setInspectionPhase('approaching')
  }, [look, perspective, player, products, setInspectionPhase])

  const finishApproach = useCallback(() => {
    if (phaseRef.current === 'approaching') setInspectionPhase('fading')
  }, [setInspectionPhase])
  const returnToMall = useCallback(() => {
    const previous = phaseRef.current
    if (previous === 'inspection') setInspectionPhase('leaving')
    else if (previous === 'approaching' || previous === 'fading') setInspectionPhase('returning')
  }, [setInspectionPhase])
  const restorePlayer = useCallback(() => {
    if (saved.current) {
      player.restore(saved.current.player)
      look.restore(saved.current.look)
      setPerspective(saved.current.perspective)
      saved.current = null
    }
    setInspection(null)
    setInspectionPhase('walking')
    requestAnimationFrame(() => sectionRef.current?.querySelector('canvas')?.focus({ preventScroll: true }))
  }, [look, player, setInspectionPhase])

  const reducedMotion = useSyncExternalStore(subscribeMotion, () => motionPreference.matches)
  const visible = useSyncExternalStore(subscribeVisibility, () => document.visibilityState === 'visible')
  const animateWater = !reducedMotion && visible

  const handleAtriumReady = useCallback(() => {
    setAtriumReady(true)
  }, [])

  const handleZoneChange = useCallback((nextZone: MallZone) => {
    if (nextZone !== lastZoneRef.current) {
      lastZoneRef.current = nextZone
      if (sectionRef.current) sectionRef.current.dataset.zone = nextZone
    }
  }, [])

  const readMovementBounds = useCallback(
    (scene: Parameters<typeof readExteriorBoundaries>[0]) => {
      const extPlayer = readExteriorBoundaries(scene)?.player ?? []
      const intPlayer = atriumReadyRef.current
        ? atriumBoundaries.readyPlayer
        : atriumBoundaries.lockedPlayer
      return [...extPlayer, ...intPlayer, ...(shopRef.current?.playerBounds ?? [nexTechGate])]
    },
    [atriumBoundaries],
  )

  const readBoundaryVersion = useCallback(
    () => shopRef.current ?? atriumReadyRef.current,
    [],
  )

  const [baseCameraBounds] = useState(() => [
    ...atriumBoundaries.camera,
    new Box3(new Vector3(...nexTechGate.min), new Vector3(...nexTechGate.max)),
  ])
  const cameraBounds = useMemo(() => shopRevision && shop
    ? [...atriumBoundaries.camera, ...shop.cameraBounds] : baseCameraBounds, [atriumBoundaries, baseCameraBounds, shop, shopRevision])
  const getExtraCameraBounds = useCallback(() => cameraBounds, [cameraBounds])

  useEffect(() => {
    if (phase !== 'fading' && phase !== 'leaving') return
    const timer = window.setTimeout(
      () => setInspectionPhase(phase === 'fading' ? 'inspection' : 'returning'), reducedMotion ? 0 : 185,
    )
    return () => window.clearTimeout(timer)
  }, [phase, reducedMotion, setInspectionPhase])

  useEffect(() => {
    if (inspection && inspection.collection !== products) returnToMall()
  }, [inspection, products, returnToMall])

  useEffect(() => {
    if (phase !== 'approaching' && phase !== 'fading') return
    cancelButton.current?.focus({ preventScroll: true })
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      returnToMall()
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [phase, returnToMall])


  useEffect(() => {
    function switchPerspective(event: KeyboardEvent) {
      if (
        phaseRef.current !== 'walking' ||
        event.code !== 'KeyV' ||
        event.repeat ||
        event.defaultPrevented ||
        event.isComposing ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      ) {
        return
      }
      if (
        event.target instanceof HTMLElement &&
        (event.target.isContentEditable || event.target.closest('input, select, textarea, button'))
      ) {
        return
      }
      setPerspective(value => (value === 'third-person' ? 'first-person' : 'third-person'))
    }
    window.addEventListener('keydown', switchPerspective)
    return () => window.removeEventListener('keydown', switchPerspective)
  }, [])

  const showStudio = phase === 'inspection' || phase === 'leaving'
  const hoveredCommerce = hoveredSelection ? getProductView(hoveredSelection.productId) : null
  const liveHoverLabel = hoveredSelection ? (hoveredCommerce?.name ?? hoverName) : hoverName
  const hoverHint = liveHoverLabel
    ? (hoveredCommerce?.priceLabel ? `Click to inspect ${liveHoverLabel} · ${hoveredCommerce.priceLabel}` : `Click to inspect ${liveHoverLabel}`)
    : ''

  return (
    <section
      ref={sectionRef}
      className="mall-view"
      aria-labelledby="mall-title"
      data-atrium-ready={atriumReady ? 'true' : 'false'}
      data-perspective={perspective}
      data-zone="exterior"
      data-inspection={phase}
      data-nextech-ready={!!shop}
      data-nextech-products={shop?.displays.size ?? 0}
    >
      <div className="mall-header">
        <h1 id="mall-title">Explore MallVerse</h1>
        <div className="mall-controls">
          <div className="mall-views" role="group" aria-label="Player perspective">
            {(['third-person', 'first-person'] as const).map(mode => (
              <button
                key={mode}
                type="button"
                disabled={phase !== 'walking'}
                aria-pressed={perspective === mode}
                onClick={event => {
                  setPerspective(mode)
                  if (event.detail > 0) event.currentTarget.blur()
                }}
              >
                {mode === 'third-person' ? 'Third Person' : 'First Person'}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="mall-pointer-btn"
            disabled={phase !== 'walking'}
            aria-pressed={pointerLockMode}
            onClick={event => {
              setPointerLockMode(v => !v)
              if (event.detail > 0) event.currentTarget.blur()
            }}
          >
            {pointerLocked ? 'Mouse Look (Esc)' : pointerLockMode ? 'Click View to Lock' : 'Mouse Look'}
          </button>
        </div>
      </div>

      <div
        className="mall-stage"
        role="region"
        aria-label="Explore MallVerse Exterior, Grand Atrium and NexTech"
        data-product-hover={!!hoverName}
      >
        {!atriumReady && (
          <div className="mall-status-pill" role="status">
            Preparing Grand Atrium…
          </div>
        )}
        <MallErrorBoundary>
          <Canvas
            shadows="percentage"
            frameloop="demand"
            dpr={[1, 1.5]}
            camera={{ near: 0.12, far: 2000 }}
            gl={{ toneMapping: NeutralToneMapping, toneMappingExposure: 1.04 }}
            fallback={<MallFallback />}
          >
            <ConnectedWorld
              player={player}
              animateWater={animateWater}
              characterModel={character?.asset?.model}
              onAtriumReady={handleAtriumReady}
              onZoneChange={handleZoneChange}
              onPrepareShop={handlePrepareShop}
              reflectionDirtyRef={reflectionDirtyRef}
              paused={showStudio}
              doorRevisionRef={doorRevisionRef}
              atriumReadyRef={atriumReadyRef}
            />
            <PlayerMovementControls
              player={player}
              look={look}
              enabled={phase === 'walking'}
              perspective={perspective}
              readBoundaries={readMovementBounds}
              boundaryVersion={readBoundaryVersion}
              touchControls={touchControls}
            />
            <MallPlayerCamera
              player={player.transform}
              look={look}
              perspective={perspective}
              pointerLockMode={pointerLockMode}
              onPointerLockChange={setPointerLocked}
              getExtraCameraBounds={getExtraCameraBounds}
              enabled={phase === 'walking'}
            />
            {character?.asset && (
              <PlayerCharacter
                asset={character.asset}
                player={player}
                paused={showStudio}
                roomName={worldRootName}
                lightingName={unifiedLightingName}
              />
            )}
            {!shop && <mesh position={[nexTechEntrance[0] - 0.08, 2.25, nexTechEntrance[2]]}>
              <boxGeometry args={[0.12, 4.5, 18]} />
              <meshStandardMaterial color="#322f2d" roughness={0.85} />
            </mesh>}
            {prepareShop && <ShopLoadBoundary onError={handleShopError}>
              <Suspense fallback={null}>
                <ConnectedNexTech player={player.transform} products={products} onReady={handleShopReady}
                  onStatus={setShopStatus} onChanged={handleShopChanged} pausePreparation={pausePreparation} />
              </Suspense>
            </ShopLoadBoundary>}
            <MallProductPicking shop={shop} player={player.transform} enabled={phase === 'walking'}
              pointerLockPending={pointerLockMode && !pointerLocked} onHover={handleHover} onNearby={handleNearby} onSelect={selectProduct} />
            <MallProductApproach shop={shop} selection={inspection?.selection ?? null} phase={phase}
              onArrive={finishApproach} onRestore={restorePlayer} reducedMotion={reducedMotion} />
            <MallProductStudio warm={!!shop} active={showStudio} session={inspection?.studio ?? null} onError={setStudioError} />
          </Canvas>
        </MallErrorBoundary>
        <PlayerTouchControls controlsRef={touchControls} enabled={phase === 'walking'} />
        {phase === 'walking' && hoverHint && <p className="mall-status-pill mall-product-hint">{hoverHint}</p>}
        {(phase === 'approaching' || phase === 'fading') && inspection && (
          <button className="mall-inspection-cancel" ref={cancelButton} onClick={returnToMall}>Cancel inspection</button>
        )}
        {(phase === 'fading' || phase === 'leaving') && <div className="mall-studio-fade" />}
        {inspection && (
          <ProductViewer active={showStudio} product={inspection.product} onReturnToShowroom={returnToMall} sceneFailed={studioFailed}
            renderScene={options => <StudioControls session={inspection.studio} options={options} />} />
        )}
      </div>

      {phase === 'walking' && nearby.length > 0 && <div className="mall-controls mall-nearby" aria-label="Nearby displays">
        {nearby.map(({ selection, product }) => {
          const commerce = getProductView(product.id, product.storeId)
          const label = commerce.name ?? product.name
          return (
            <button key={selection.displayLocationId}
              onClick={() => {
                if (shopRef.current?.nearby().some(display => display.selection === selection)) selectProduct(selection)
              }}>
              Inspect {label}{commerce.priceLabel ? ` · ${commerce.priceLabel}` : ''}
            </button>
          )
        })}
      </div>}
      {phase === 'walking' && prepareShop && (!shop || shopStatus) &&
        <p className="mall-shop-status" role="status">{shopStatus}</p>}
      <div className="mall-caption">
        <p>
          {pointerLocked ? 'Move mouse to look · Esc unlocks' : 'Drag to look'}
          {perspective === 'third-person' && ' · Scroll or pinch to zoom'} · V switches perspective
          <span className="zone-keyboard-help"> · WASD or arrows to move · Shift to sprint</span>
          <span className="zone-touch-help"> · Use the joystick to move · Hold Sprint to run</span>
        </p>
        <p>Exterior · Grand Atrium · NexTech</p>
      </div>
      {character?.failed && (
        <p role="status">Character unavailable. Movement and camera controls are active.</p>
      )}
    </section>
  )
}
