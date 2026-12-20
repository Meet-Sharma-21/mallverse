import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { useLayoutEffect, useRef, type RefObject } from 'react'
import {
  Color, DirectionalLight, HemisphereLight, MathUtils, Mesh, MeshPhysicalMaterial,
  NeutralToneMapping, PerspectiveCamera, type Texture,
} from 'three'
import type { ArrivalAtrium } from './arrivalAtrium'
import { advanceTravel, collectionEnd, collectionStart, sampleArrival, storyLength } from './arrivalPath'
import { buildExterior } from '../world/exterior/architecture'
import { loadExteriorDaylight } from '../world/exterior/daylight'
import { lightingTransition } from '../world/mall/portalLighting'

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
const skyLight = new Color('#e9ecf1')
const groundLight = new Color('#b99477')
type SceneProps = {
  scroll: RefObject<number>
  registerWake: (listener: (() => void) | null) => void
  present: (progress: number, still?: boolean) => void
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

function ArrivalSequence({ scroll, registerWake, present }: SceneProps) {
  const sun = useRef<DirectionalLight>(null)
  const hemi = useRef<HemisphereLight>(null)
  const get = useThree(state => state.get)
  const intro = useRef(0)
  const guide = useRef(0)
  const travel = useRef(0)
  const planted = useRef(false)
  const glass = useRef<MeshPhysicalMaterial>(null)
  const sky = useRef<Texture>(null)
  const plaza = useRef<ReturnType<typeof buildExterior> | null>(null)
  const atrium = useRef<ArrivalAtrium | null>(null)

  useLayoutEffect(() => {
    const { gl, scene, camera, invalidate } = get()
    let requested = false
    let mounted = true
    let cancelBake: (() => void) | undefined
    const unavailable = () => {
      if (!mounted) return
      gl.domElement.classList.add('atrium-unavailable')
      invalidate()
    }
    const update = () => {
      if (!gl.domElement.classList.contains('arrival-ready')) present(scroll.current, true)
      // Start when the visitor scrolls past Discover, before the first
      // editorial change. A stationary homepage only needs the exterior.
      if (!reducedMotion.matches && scroll.current > 0.08 && !requested) {
        requested = true
        void import('./arrivalAtrium').then(({ prepareAtrium }) => {
          if (!mounted) return
          cancelBake = prepareAtrium(gl, scene, camera, invalidate, room => {
            atrium.current = room
          }, unavailable)
        }).catch(unavailable)
      }
      invalidate()
    }
    registerWake(update)
    reducedMotion.addEventListener('change', update)
    update()
    return () => {
      mounted = false
      registerWake(null)
      reducedMotion.removeEventListener('change', update)
      cancelBake?.()
      atrium.current?.dispose()
      atrium.current = null
    }
  }, [get, registerWake, scroll, present])

  useLayoutEffect(() => {
    const { scene, gl, invalidate } = get()
    planted.current = false
    const exterior = buildExterior(Math.min(4, gl.capabilities.getMaxAnisotropy()), invalidate, () => {
      if (sun.current) sun.current.shadow.needsUpdate = true
    }, { connectedPortal: true, entranceLighting: true, onVegetationReady: () => { planted.current = true } })
    // Two fine frosted safety bands make the sliding glass legible at eye level.
    const pane = exterior.doors.glazing
    pane.envMapIntensity = 1.45
    pane.onBeforeCompile = shader => {
      shader.vertexShader = 'varying vec2 panelUv;\n' + shader.vertexShader.replace(
        '#include <uv_vertex>', '#include <uv_vertex>\n panelUv = uv;',
      )
      shader.fragmentShader = 'varying vec2 panelUv;\n' + shader.fragmentShader.replace(
        '#include <opaque_fragment>', `
          float line = abs(abs(panelUv.y - 0.34) - 0.009);
          float frost = 1.0 - smoothstep(0.001, 0.003 + fwidth(line), line);
          outgoingLight = mix(outgoingLight, vec3(0.86, 0.77, 0.61), frost * 0.82);
          diffuseColor.a = max(diffuseColor.a, 0.68 * frost);
          #include <opaque_fragment>
        `,
      )
    }
    plaza.current = exterior
    scene.add(exterior.zone)
    const releaseDaylight = loadExteriorDaylight(scene, gl, invalidate, {
      onSkyReady(texture) {
        sky.current = texture
        scene.background = texture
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
      present(scroll.current, true)
    }
    gl.domElement.addEventListener('webglcontextlost', showStill)
    return () => {
      gl.domElement.removeEventListener('webglcontextlost', showStill)
      sky.current = null
      plaza.current = null
      glass.current = null
      scene.background = scene.environment = null
      releaseDaylight()
      scene.remove(exterior.zone)
      exterior.dispose()
    }
  }, [get, present, scroll])

  useFrame(({ camera, size, gl, scene, invalidate }, delta) => {
    const exterior = plaza.current
    const light = hemi.current
    if (!exterior || !light || !sun.current || !(camera instanceof PerspectiveCamera) || !size.width || !size.height) return
    const room = atrium.current
    const fallback = reducedMotion.matches || gl.domElement.classList.contains('atrium-unavailable')
    const requested = scroll.current
    const dt = Math.min(delta, 0.05)
    if (planted.current && scene.environment && sky.current) {
      // A restored page can start at any depth. Hold its poster until the
      // requested geometry is ready. During normal travel wait on the plaza.
      const target = fallback ? 0 : Math.min(requested, room?.ready ? storyLength : 1)
      if (!gl.domElement.classList.contains('arrival-ready')) {
        if (!fallback && requested > 1 && !room?.ready) return
        gl.domElement.classList.add('arrival-ready')
        guide.current = travel.current = target
      }
      if (fallback) guide.current = travel.current = 0
      else if (guide.current !== target || travel.current !== target) {
        // The guide bounds large browser jumps. A short second response
        // rounds off velocity reversals without intercepting native scroll.
        guide.current = advanceTravel(guide.current, target, dt)
        travel.current = MathUtils.damp(travel.current, guide.current, 27, dt)
        if (guide.current === target && Math.abs(travel.current - target) < 0.0001) travel.current = target
        else invalidate()
      } else if (target === 0 && intro.current < 1) {
        intro.current = Math.min(1, intro.current + Math.min(delta, 0.08) / 5.5)
        invalidate()
      }
      present(fallback ? requested : travel.current, fallback)
    }

    const aspect = size.width / size.height
    const pose = sampleArrival(travel.current, aspect, intro.current)
    camera.position.set(pose.x, pose.y, pose.z)
    camera.rotation.set(pose.pitch, pose.yaw, 0, 'YXZ')
    camera.fov = pose.fov
    camera.setViewOffset(aspect, 1, (0.5 - pose.anchor) * aspect, pose.shift, aspect, 1)

    const z = pose.z
    const approach = MathUtils.smoothstep(travel.current, 0, 1)
    const blend = 1 - MathUtils.smoothstep(z, lightingTransition.inside, lightingTransition.outside)
    // Distant glazing reflects the plaza. Reveal the actual lobby behind it
    // as the lens moves under the canopy, well before the leaves slide apart.
    exterior.doors.present(pose.doors, 0.28 + 0.72 * MathUtils.smoothstep(z, 55, 72))
    exterior.zone.visible = z >= 39.6
    scene.environmentIntensity = MathUtils.lerp(0.84 + 0.18 * approach, 1, blend)
    if (glass.current) glass.current.envMapIntensity = 2.4 + 0.5 * approach
    if (room?.ready) {
      // The canopy and vestibule ceiling occlude both skies here. The two
      // environments remain bound to their own surfaces throughout the shot.
      scene.background = z < 46 ? room.sky : sky.current
      scene.backgroundRotation.y = z < 46 ? 0 : 0.2
      scene.backgroundIntensity = z < 46 ? 0.74 : 1
      sun.current.intensity = 3.6 * (1 - blend)
      light.color.lerpColors(skyLight, room.hemi.color, blend)
      light.groundColor.lerpColors(groundLight, room.hemi.groundColor, blend)
      light.intensity = MathUtils.lerp(0.46, room.hemi.intensity, blend)
      room.update(z, blend, dt, travel.current >= collectionStart && travel.current <= collectionEnd)
    }
  })

  return (
    <>
      <fog attach="fog" args={['#e5d6c3', 65, 330]} />
      <mesh rotation-x={-Math.PI / 2} position-y={-0.25} receiveShadow>
        <planeGeometry args={[2400, 2400]} />
        <meshStandardMaterial color="#c1bcb1" roughness={1} />
      </mesh>
      <hemisphereLight ref={hemi} args={['#e9ecf1', '#b99477', 0.46]} />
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
