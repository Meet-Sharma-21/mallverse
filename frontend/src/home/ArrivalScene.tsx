import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { useLayoutEffect, useRef, type RefObject } from 'react'
import { DirectionalLight, MathUtils, Mesh, MeshPhysicalMaterial, NeutralToneMapping, PerspectiveCamera } from 'three'
import type { createArrivalAtrium } from './arrivalAtrium'
import { buildExterior } from '../world/exterior/architecture'
import { loadExteriorDaylight } from '../world/exterior/daylight'
import { exteriorLayout } from '../world/exterior/layout'

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
type SceneProps = {
  scroll: RefObject<{ progress: number; atrium: boolean; collection: boolean }>
  registerWake: (listener: (() => void) | null) => void
}

// Shift the lens instead of tilting the building. The canopy stays in the
// right third on wide screens and above the headline in portrait.
function compose(camera: PerspectiveCamera, aspect: number, intro: number, t: number) {
  const wide = aspect > 1
  const remaining = (1 - intro) ** 2
  const startX = wide ? 32 + 5 * remaining : 17 + 3 * remaining
  const startZ = wide ? 83 + 4 * remaining : 94 + 3 * remaining
  const canopy = exteriorLayout.canopy.z[1]
  // Sweep across the plaza first, then descend along the entrance axis.
  camera.position.set(
    MathUtils.lerp(startX, wide ? 7 : 4.8, t * (1.6 - 0.6 * t)),
    MathUtils.lerp(4.25 + 1.25 * remaining, 1.8, t),
    MathUtils.lerp(startZ, canopy + (wide ? 17.5 : 19), t * (0.3 + 0.7 * t)),
  )
  camera.lookAt(0, camera.position.y, canopy)
  const startAnchor = wide ? MathUtils.clamp(0.48 + 0.36 / aspect, 0.65, 0.735) : 0.46
  const anchor = MathUtils.lerp(startAnchor, wide ? 0.69 : 0.5, t)
  camera.fov = wide ? 46 : 60
  const shift = wide ? -0.225 - 0.085 * t : -0.018 - 0.015 * t
  camera.setViewOffset(aspect, 1, (0.5 - anchor) * aspect, shift, aspect, 1)
}

// This material belongs to the landing scene. Shade the curtain-wall joints
// and two recessed light strips behind each pane without building an interior.
function lightGlass(glass: MeshPhysicalMaterial) {
  glass.envMapIntensity = 2.4
  glass.envMapRotation.y = 0.2
  glass.color.setHex(0x132126)
  glass.roughness = 0.05
  glass.clearcoatRoughness = 0.04
  glass.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
      vec3 ray = (vec4(-vViewPosition, 0.0) * viewMatrix).xyz;
      vec3 pane = cameraPosition + ray;
      vec2 slope = ray.xy / max(1.0, -ray.z);
      float level = mod(pane.y - 0.5, 6.0);
      float joint = abs(mod(level + 1.5, 3.0) - 1.5);
      float soffit = abs(level + slope.y * 2.0 - 5.42);
      float inner = abs(level + slope.y * 4.5 - 5.42);
      float baffle = abs(fract((pane.x + slope.x * 2.0) / 3.0) - 0.5);
      vec3 strips = vec3(1.0, 0.58, 0.24) * smoothstep(0.018, 0.055, baffle);
      strips *= 0.25 * exp(-soffit * 23.0) + 0.095 * exp(-inner * 12.0) + 0.045 * exp(-soffit * 2.0);
      outgoingLight = (outgoingLight + strips) * mix(0.48, 1.0, smoothstep(0.0, 0.09, joint));
      #include <opaque_fragment>
    `)
  }
}

function ArrivalSequence({ scroll, registerWake }: SceneProps) {
  const sun = useRef<DirectionalLight>(null)
  const get = useThree(state => state.get)
  const intro = useRef(0)
  const travel = useRef(0)
  const planted = useRef(false)
  const glass = useRef<MeshPhysicalMaterial>(null)
  const atrium = useRef<ReturnType<typeof createArrivalAtrium> | null>(null)

  useLayoutEffect(() => {
    const { gl, invalidate } = get()
    let requested = false
    let mounted = true
    // Start once on the approach. Reversing direction retains the prepared room.
    const update = () => {
      if (!reducedMotion.matches && scroll.current.progress >= 0.75 && !requested) {
        requested = true
        void import('./arrivalAtrium').then(({ createArrivalAtrium }) => {
          if (mounted) atrium.current = createArrivalAtrium(gl, invalidate)
        }).catch(() => {
          if (mounted) gl.domElement.classList.add('atrium-unavailable')
        })
      }
      invalidate()
    }
    registerWake(() => { if (!reducedMotion.matches) update() })
    reducedMotion.addEventListener('change', update)
    update()
    return () => {
      mounted = false
      registerWake(null)
      reducedMotion.removeEventListener('change', update)
      atrium.current?.dispose()
      atrium.current = null
    }
  }, [get, registerWake, scroll])

  useLayoutEffect(() => {
    const { scene, gl, invalidate } = get()
    planted.current = false
    const exterior = buildExterior(Math.min(4, gl.capabilities.getMaxAnisotropy()), invalidate, () => {
      if (sun.current) sun.current.shadow.needsUpdate = true
    }, { onVegetationReady: () => { planted.current = true } })
    scene.add(exterior.zone)
    const releaseDaylight = loadExteriorDaylight(scene, gl, invalidate, {
      onSkyReady(sky) {
        scene.background = sky
        scene.backgroundRotation.y = 0.2
      },
      onEnvironmentReady(environment) {
        scene.environment = environment
        scene.environmentIntensity = 0.84
        const glazing = exterior.zone.getObjectByName('glazing surfaces')
        if (glazing instanceof Mesh && glazing.material instanceof MeshPhysicalMaterial) {
          glass.current = glazing.material
          glazing.material.envMap = environment
          lightGlass(glazing.material)
          glazing.material.needsUpdate = true
        }
      },
    })
    const showStill = () => {
      // The generated reflection target is lost along with its WebGL context.
      scene.environment = null
      gl.domElement.classList.remove('arrival-ready')
    }
    gl.domElement.addEventListener('webglcontextlost', showStill)
    return () => {
      gl.domElement.removeEventListener('webglcontextlost', showStill)
      glass.current = null
      scene.background = scene.environment = null
      releaseDaylight()
      scene.remove(exterior.zone)
      exterior.dispose()
    }
  }, [get])

  useFrame(({ camera, size, gl, scene, invalidate }, delta) => {
    if (!(camera instanceof PerspectiveCamera) || !size.width || !size.height) return
    const room = atrium.current
    const { progress, atrium: requested, collection } = scroll.current
    const inside = !!room?.ready && !reducedMotion.matches && requested
    if (planted.current && scene.environment && scene.background) {
      // Hold the entrance pose during the dissolve, including fast reversals.
      const atEntrance = inside ? room.mix < 1 : !!room?.mix
      const target = atEntrance ? 1 : Math.min(inside ? 2 : 1, progress)
      if (!gl.domElement.classList.contains('arrival-ready')) {
        // On a deep scroll restoration keep the still until the right room is visible.
        if (!requested || room?.mix === 1 || reducedMotion.matches) {
          gl.domElement.classList.add('arrival-ready')
        }
        travel.current = target
      }
      if (reducedMotion.matches) travel.current = 0
      else if (travel.current !== target) {
        // The first demand frame can include seconds of idle time.
        const dt = Math.min(delta, 1 / 30)
        const eased = MathUtils.damp(travel.current, target, 14, dt)
        // A large wheel flick or End key should still reveal the full interior arc.
        const step = 0.72 * dt
        const next = room?.mix ? MathUtils.clamp(eased, travel.current - step, travel.current + step) : eased
        travel.current = Math.abs(target - next) < 0.0005 ? target : next
        invalidate()
      } else if (target === 0 && intro.current < 1) {
        intro.current = Math.min(1, intro.current + Math.min(delta, 0.08) / 5.5)
        invalidate()
      }
    }
    const aspect = size.width / size.height
    const exterior = () => {
      const t = MathUtils.smoothstep(travel.current, 0, 1)
      compose(camera, aspect, intro.current, t)
      // Lift the shadowed canopy and cloud detail with the existing filtered sky.
      scene.environmentIntensity = 0.84 + 0.18 * t
      if (glass.current) glass.current.envMapIntensity = 2.4 + 0.5 * t
      gl.render(scene, camera)
    }
    if (room?.ready && (room.mix > 0 || (inside && travel.current >= 1))) {
      room.render(inside, travel.current, aspect, reducedMotion.matches ? 1 : Math.min(delta, 0.05), exterior, collection)
    } else exterior()
  }, 1)

  return (
    <>
      <fog attach="fog" args={['#e5d6c3', 65, 330]} />
      <mesh rotation-x={-Math.PI / 2} position-y={-0.25} receiveShadow>
        <planeGeometry args={[2400, 2400]} />
        <meshStandardMaterial color="#c1bcb1" roughness={1} />
      </mesh>
      <hemisphereLight args={['#e9ecf1', '#b99477', 0.46]} />
      <directionalLight ref={sun} castShadow position={[-107, 59, 86]} intensity={3.6} color="#ffd2a0"
        shadow-camera-left={-80} shadow-camera-right={103} shadow-camera-top={77} shadow-camera-bottom={-80}
        shadow-camera-near={46} shadow-camera-far={235} shadow-mapSize={[2048, 2048]}
        shadow-radius={1.15} shadow-normalBias={0.065} shadow-bias={-0.00034} shadow-autoUpdate={false} shadow-needsUpdate />
    </>
  )
}

export default function ArrivalScene(props: SceneProps) {
  return (
    <Canvas style={{ pointerEvents: 'none' }} shadows="percentage" frameloop="demand" dpr={[1, 1.5]} camera={{ far: 2000 }}
      gl={{ toneMapping: NeutralToneMapping, toneMappingExposure: 1.04 }}>
      <ArrivalSequence {...props} />
    </Canvas>
  )
}
