import { createPortal, useFrame, useThree } from '@react-three/fiber'
import { Component, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Color, DirectionalLight, Mesh, PerspectiveCamera, Scene, Texture } from 'three'
import { InspectionContent, type InspectionProps } from '../../products/ProductScene'
import { createStudioReflection } from '../../products/studioReflection'

import type { StudioSession } from './studioSession'

export function StudioControls({ session, options }: { session: StudioSession; options: InspectionProps }) {
  useLayoutEffect(() => { session.publish(options) }, [options, session])
  useLayoutEffect(() => () => session.publish(null), [session])
  return null
}

class StudioBoundary extends Component<{ onError: () => void; children: ReactNode }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch() { this.props.onError() }
  render() { return this.state.failed ? null : this.props.children }
}

export function MallProductStudio({ warm, active, session, onError }: { warm: boolean; active: boolean; session: StudioSession | null; onError: () => void }) {
  const [scene] = useState(() => {
    const studio = new Scene()
    studio.name = 'NexTech inspection studio'
    studio.background = new Color('#222325')
    studio.environmentIntensity = 0.75
    return studio
  })
  const [loadingScene] = useState(() => {
    const background = new Scene()
    background.name = 'NexTech inspection studio'
    background.background = new Color('#222325')
    return background
  })
  const [camera] = useState(() => new PerspectiveCamera())
  const get = useThree(state => state.get)
  const retained = useRef<ReturnType<typeof createStudioReflection> | null>(null)
  const [probe, setProbe] = useState<ReturnType<typeof createStudioReflection> | null>(null)
  useLayoutEffect(() => () => { retained.current?.dispose(); retained.current = null }, [])

  useLayoutEffect(() => {
    if ((!warm && !session) || retained.current) return
    const prepare = () => {
      const { gl } = get()
      const shadowUpdate = gl.shadowMap.needsUpdate
      try {
        retained.current = createStudioReflection(gl)
        setProbe(retained.current)
        get().invalidate()
      } catch {
        if (session) onError()
      } finally {
        gl.shadowMap.needsUpdate = shadowUpdate
      }
    }
    // Warm the shared studio probe before any product is requested. Let the
    // showroom's scheduled material uploads complete first where possible.
    if (!session && 'requestIdleCallback' in window) {
      const idle = requestIdleCallback(prepare, { timeout: 1500 })
      return () => cancelIdleCallback(idle)
    }
    const frame = requestAnimationFrame(prepare)
    return () => cancelAnimationFrame(frame)
  }, [get, onError, session, warm])

  useFrame(({ gl, scene: world, camera: playerCamera }) => {
    if (!active || !session) {
      gl.render(world, playerCamera)
      return
    }
    const exposure = gl.toneMappingExposure
    const shadowUpdate = gl.shadowMap.needsUpdate
    // The world and its camera remain mounted. This frame belongs to the studio alone.
    gl.toneMappingExposure = 0.94
    gl.shadowMap.needsUpdate = scene.children.some(object =>
      object instanceof DirectionalLight && object.shadow.needsUpdate)
    try {
      gl.render(session.isPrepared() ? scene : loadingScene, camera)
    } finally {
      gl.toneMappingExposure = exposure
      gl.shadowMap.needsUpdate = shadowUpdate
    }
  }, 1)

  return probe && session ? createPortal(
    <StudioBoundary key={session.id} onError={onError}>
      <StudioContent session={session} environment={probe.texture} onError={onError} />
    </StudioBoundary>, scene, { camera },
  ) : null
}

function StudioContent({ session, environment, onError }: {
  session: StudioSession
  environment: Texture
  onError: () => void
}) {
  const options = useSyncExternalStore(session.subscribe, session.read)
  const get = useThree(state => state.get)
  const abort = useRef<AbortController | null>(null)
  const [prepared, setPrepared] = useState(false)
  const reportReady = options?.onReady
  useEffect(() => () => abort.current?.abort(), [])

  const prepareModel = useCallback(() => {
    if (abort.current && !abort.current.signal.aborted) return
    const controller = new AbortController()
    abort.current = controller
    const { signal } = controller
    const { gl, scene, camera, invalidate } = get()
    const textures = new Set<Texture>()
    scene.traverse(object => {
      if (!(object instanceof Mesh)) return
      for (const material of [object.material].flat()) {
        for (const value of Object.values(material)) {
          if (value instanceof Texture && !value.isRenderTargetTexture) textures.add(value)
        }
      }
    })
    const nextPaint = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    void (async () => {
      // Upload the rendered model's actual textures, including its finished
      // screen materials, one at a time before its first visible draw.
      for (const texture of textures) {
        await nextPaint()
        signal.throwIfAborted()
        gl.initTexture(texture)
      }
      await nextPaint()
      signal.throwIfAborted()
      // A driver can keep reporting a pending parallel compile even after the
      // textures have uploaded. Let the first draw finish it if the wait runs long.
      let deadline: number | undefined
      try {
        await Promise.race([
          gl.compileAsync(scene, camera),
          new Promise<void>(resolve => { deadline = window.setTimeout(resolve, 650) }),
        ])
      } finally {
        window.clearTimeout(deadline)
      }
      signal.throwIfAborted()
      session.markPrepared()
      setPrepared(true)
      reportReady?.()
      invalidate()
    })().catch(() => {
      if (!signal.aborted) onError()
    })
  }, [get, onError, reportReady, session])
  return options ? <InspectionContent {...options} active={prepared && options.active} onReady={prepareModel} environment={environment} /> : null
}
