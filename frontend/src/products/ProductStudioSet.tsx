import { useThree } from '@react-three/fiber'
import { useLayoutEffect } from 'react'
import type { MeshStandardMaterial, Texture } from 'three'
import { createStudioReflection } from './studioReflection'

const charcoal = '#222325'
export const productShadowLayer = 1
function useStudioReflections(environment?: Texture) {
  const get = useThree(state => state.get)
  useLayoutEffect(() => {
    const { scene, gl, invalidate } = get()
    const previous = scene.environment
    const owned = environment ? undefined : createStudioReflection(gl)
    scene.environment = environment ?? owned!.texture
    invalidate()
    return () => {
      scene.environment = previous
      owned?.dispose()
    }
  }, [environment, get])
}

const floorScale = 60

function shadeFloor(shader: Parameters<MeshStandardMaterial['onBeforeCompile']>[0]) {
  shader.vertexShader = 'varying vec2 studioFloorUv;\n' + shader.vertexShader.replace('#include <begin_vertex>', `
    #include <begin_vertex>
    studioFloorUv = uv;
  `)
  shader.fragmentShader = 'varying vec2 studioFloorUv;\n' + shader.fragmentShader.replace('#include <color_fragment>', `
    #include <color_fragment>
    // Fade the pool of light in model-relative units so it works at every scale and angle.
    float radius = length((studioFloorUv - 0.5) * ${floorScale.toFixed(1)});
    float pool = exp(-radius * radius * 0.22);
    diffuseColor.rgb *= mix(0.52, 1.0, pool);
  `)
}

export default function ProductStudioSet({ span, environment }: { span: number; environment?: Texture }) {
  useStudioReflections(environment)
  const shadowReach = span * 1.18
  return (
    <>
      <color attach="background" args={[charcoal]} />
      <fog attach="fog" args={[charcoal, span * 2.9, span * 7.5]} />
      <hemisphereLight color="#f5f7fa" groundColor="#c0bcb6" intensity={0.62} />
      <directionalLight castShadow color="#fffcf8" intensity={1.53}
        position={[-span * 0.85, span * 2.6, span * 0.46]}
        shadow-mapSize={[512, 512]} shadow-radius={environment ? 3.5 : 12} shadow-intensity={0.66} shadow-blurSamples={8}
        shadow-camera-near={span * 0.6} shadow-camera-far={span * 4.6}
        shadow-camera-left={-shadowReach} shadow-camera-right={shadowReach}
        shadow-camera-top={shadowReach} shadow-camera-bottom={-shadowReach}
        shadow-bias={-0.00018} shadow-normalBias={span * 0.0012}
        shadow-autoUpdate={false} shadow-needsUpdate
        onUpdate={light => {
          // VSM also renders receivers by default. Keep the floor from shadowing itself.
          light.shadow.camera.layers.set(productShadowLayer)
          light.shadow.camera.updateProjectionMatrix()
        }} />
      <directionalLight color="#f7f9ff" intensity={0.46} position={[3, 2, -4]} />
      <mesh rotation-x={-Math.PI / 2} receiveShadow>
        <planeGeometry args={[span * floorScale, span * floorScale]} />
        <meshStandardMaterial color="#47494c" roughness={0.96} envMapIntensity={0.24} onBeforeCompile={shadeFloor} />
      </mesh>
    </>
  )
}
