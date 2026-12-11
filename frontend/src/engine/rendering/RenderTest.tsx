import { OrbitControls } from '@react-three/drei'
import { Canvas, useFrame } from '@react-three/fiber'
import { Component, useId, useRef, type ReactNode } from 'react'
import type { Group } from 'three'
import './RenderTest.css'

function WebGLFallback() {
  return (
    <p className="render-test__fallback" role="status">
      The 3D test could not start. Try a browser with WebGL 2 and hardware
      acceleration enabled.
    </p>
  )
}

// Keep renderer startup errors from taking down the welcome page.
class RenderTestBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    return this.state.failed ? <WebGLFallback /> : this.props.children
  }
}

function GoldSphere() {
  const sphere = useRef<Group>(null)

  useFrame((_, delta) => {
    if (sphere.current) {
      sphere.current.rotation.y += delta * 0.45
    }
  })

  return (
    <group ref={sphere} position={[0, 1, 0]}>
      <mesh castShadow>
        <sphereGeometry args={[1, 48, 32]} />
        <meshStandardMaterial color="#eab64f" metalness={0.72} roughness={0.28} />
      </mesh>
      {/* A darker gold meridian makes the rotation visible. */}
      <mesh>
        <sphereGeometry args={[1.003, 4, 32, 0, 0.14]} />
        <meshStandardMaterial color="#a96521" metalness={0.65} roughness={0.36} />
      </mesh>
    </group>
  )
}

export default function RenderTest() {
  const headingId = useId()

  return (
    <section className="render-test" aria-labelledby={headingId}>
      <h2 id={headingId}>3D rendering test</h2>
      <p>Drag to orbit. Scroll or pinch to zoom.</p>
      <div className="render-test__viewport">
        <RenderTestBoundary>
          <Canvas
            camera={{ position: [3, 2.3, 5.5], fov: 45, near: 0.1, far: 40 }}
            dpr={[1, 1.5]}
            fallback={<WebGLFallback />}
            shadows
          >
            <color attach="background" args={['#262830']} />
            <ambientLight intensity={0.7} />
            <directionalLight
              castShadow
              position={[3, 6, 4]}
              intensity={3}
              shadow-mapSize={[1024, 1024]}
              shadow-normalBias={0.02}
            />
            <GoldSphere />
            <mesh receiveShadow rotation={[-Math.PI / 2, 0, 0]}>
              <planeGeometry args={[40, 40]} />
              <meshStandardMaterial color="#73757a" roughness={0.92} />
            </mesh>
            <OrbitControls
              target={[0, 1, 0]}
              enableDamping
              enablePan={false}
              minDistance={3.8}
              maxDistance={10}
              maxPolarAngle={Math.PI / 2 - 0.05}
            />
          </Canvas>
        </RenderTestBoundary>
      </div>
    </section>
  )
}
