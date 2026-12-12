import { useThree } from '@react-three/fiber'
import { useLayoutEffect } from 'react'
import { Color, Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, PMREMGenerator, Scene } from 'three'

const charcoal = '#222325'
export const productShadowLayer = 1
const softboxes = [
  { position: [-3.6, 3.6, 3.2], size: [3.8, 4.5], colour: '#fffaf4', radiance: 3.1 },
  { position: [3.8, 1.7, 2.9], size: [3.2, 3.5], colour: '#f7f9ff', radiance: 1.5 },
  { position: [2.8, 2.8, -3.7], size: [1.9, 4.2], colour: '#fafbff', radiance: 2.7 },
  { position: [-3.1, 2.4, -3.9], size: [3.8, 3.6], colour: '#f9faff', radiance: 1.65 },
  { position: [0, 4.7, 0.3], size: [4.8, 2.4], colour: '#fffaf6', radiance: 1.6 },
] as const

function useStudioReflections() {
  const get = useThree(state => state.get)
  useLayoutEffect(() => {
    const { gl, scene, invalidate } = get()
    const room = new Scene()
    room.background = new Color(0.19, 0.19, 0.195)
    const plane = new PlaneGeometry()
    const materials = softboxes.map(({ position, size, colour, radiance }) => {
      const material = new MeshBasicMaterial({ color: new Color(colour).multiplyScalar(radiance) })
      material.onBeforeCompile = shader => {
        shader.vertexShader = 'varying vec2 softboxUv;\n' + shader.vertexShader.replace('#include <begin_vertex>', `
          #include <begin_vertex>
          softboxUv = uv;
        `)
        shader.fragmentShader = 'varying vec2 softboxUv;\n' + shader.fragmentShader.replace('#include <color_fragment>', `
          #include <color_fragment>
          vec2 edge = smoothstep(vec2(0.0), vec2(0.24), 0.5 - abs(softboxUv - 0.5));
          diffuseColor.rgb *= mix(0.10, 1.0, edge.x * edge.y);
        `)
      }
      const panel = new Mesh(plane, material)
      panel.position.set(position[0], position[1], position[2])
      panel.scale.set(size[0], size[1], 1)
      panel.lookAt(0, 0, 0)
      room.add(panel)
      return material
    })
    const generator = new PMREMGenerator(gl)
    const previous = scene.environment
    try {
      const reflection = generator.fromScene(room, 0.04, 0.1, 16, { size: 128 })
      reflection.texture.name = 'Product studio reflection'
      scene.environment = reflection.texture
      invalidate()
      return () => {
        scene.environment = previous
        reflection.dispose()
      }
    } finally {
      for (const material of materials) material.dispose()
      plane.dispose()
      generator.dispose()
    }
  }, [get])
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

export default function ProductStudioSet({ span }: { span: number }) {
  useStudioReflections()
  const shadowReach = span * 1.18
  return (
    <>
      <color attach="background" args={[charcoal]} />
      <fog attach="fog" args={[charcoal, span * 2.9, span * 7.5]} />
      <hemisphereLight color="#f5f7fa" groundColor="#c0bcb6" intensity={0.62} />
      <directionalLight castShadow color="#fffcf8" intensity={1.53}
        position={[-span * 0.85, span * 2.6, span * 0.46]}
        shadow-mapSize={[512, 512]} shadow-radius={12} shadow-intensity={0.66} shadow-blurSamples={8}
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
