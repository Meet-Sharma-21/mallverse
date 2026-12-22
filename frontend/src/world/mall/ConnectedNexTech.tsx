import { useThree } from '@react-three/fiber'
import { useEffect, useState, type RefObject } from 'react'
import {
  Box3, Group, MathUtils, Mesh, MeshStandardMaterial, Raycaster, Scene, Texture, Vector3,
  type Object3D, type WebGLRenderer,
} from 'three'
import type { CollisionPoint, PlayerBoxBoundary } from '../../player/playerCollision'
import type { PlayerTransform } from '../../player/playerCamera'
import type { ProductDefinition } from '../../products/types'
import { buildShowroom } from '../nextech/architecture'
import { lightShowroom } from '../nextech/lighting'
import { loadShowroomDisplays } from '../nextech/loadShowroomDisplays'
import { architectureBounds } from '../nextech/productCamera'
import { createProductPicker, type ProductSelection } from '../nextech/productSelection'
import { loadSurfaceImages, type SharedSurfaces } from '../nextech/surfaceMaps'
import { inNexTech, nexTechCentre, nexTechYaw } from './nextechPortal'

type Display = { object: Object3D; selection: ProductSelection; product: ProductDefinition; bounds: Box3 }
export type ConnectedShop = {
  room: Group
  products: Group
  playerBounds: readonly PlayerBoxBoundary[]
  cameraBounds: Box3[]
  displays: Map<string, Display>
  pick: (ray: Raycaster) => ProductSelection | null
  nearby: () => Display[]
}

const interactionRange = 3
const paint = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))

function applyRoomLighting(root: Object3D, environment: Texture, owned?: Map<MeshStandardMaterial, MeshStandardMaterial>) {
  const configured = new Set<MeshStandardMaterial>()
  root.traverse(object => {
    if (!(object instanceof Mesh)) return
    const configure = (source: MeshStandardMaterial) => {
      if (!(source instanceof MeshStandardMaterial)) return source
      const cached = owned?.get(source)
      if (cached) return cached
      const material = owned ? source.clone() : source
      if (configured.has(material)) return material
      if (owned) {
        owned.set(source, material)
        material.onBeforeCompile = source.onBeforeCompile
        material.customProgramCacheKey = source.customProgramCacheKey
      }
      configured.add(material)
      material.envMap = environment
      material.envMapRotation.y = nexTechYaw
      const compile = material.onBeforeCompile
      const key = material.customProgramCacheKey()
      material.onBeforeCompile = function (shader, renderer) {
        compile.call(this, shader, renderer)
        shader.fragmentShader = shader.fragmentShader.replace('#include <lights_fragment_end>', `
          #include <lights_fragment_end>
          // Local ceiling fill fades near the entrance. No global lights are added to the mall.
          float roomX = cameraPosition.x - dot(viewMatrix[0].xyz, vViewPosition);
          float roomFill = 1.0 - smoothstep(-34.0, -29.9, roomX);
          vec3 worldNormal = normalize(transpose(mat3(viewMatrix)) * geometryNormal);
          float upLight = 0.30 + 0.70 * smoothstep(-0.6, 0.87, worldNormal.y);
          reflectedLight.indirectDiffuse += diffuseColor.rgb * (1.0 - metalnessFactor)
            * vec3(0.24, 0.225, 0.205) * roomFill * upLight;
          // The concourse receives full daylight through the open portal. Inside,
          // the showroom probe and ceiling finish dominate the material response.
          reflectedLight.directDiffuse *= mix(1.0, 0.62, roomFill);
          reflectedLight.directSpecular *= mix(1.0, 0.72, roomFill);
        `)
      }
      material.customProgramCacheKey = () => `connected-nextech:${key}`
      return material
    }
    object.material = Array.isArray(object.material) ? object.material.map(configure) : configure(object.material)
  })
}

async function uploadTextures(root: Object3D, gl: WebGLRenderer, signal: AbortSignal, paused: () => boolean) {
  const textures = new Set<Texture>()
  root.traverse(object => {
    if (!(object instanceof Mesh)) return
    for (const material of [object.material].flat()) {
      for (const value of Object.values(material)) {
        if (value instanceof Texture && !value.isRenderTargetTexture) textures.add(value)
      }
    }
  })
  let count = 0
  for (const texture of textures) {
    while (paused() && !signal.aborted) await paint()
    signal.throwIfAborted()
    gl.initTexture(texture)
    if (++count % 2 === 0) await paint()
  }
}

function connectShop(room: Group, architecture: Group, products: Group, bounds: readonly PlayerBoxBoundary[], player: PlayerTransform) {
  const worldBox = new Box3()
  const playerBounds = bounds.map(({ kind, min, max }): PlayerBoxBoundary => {
    worldBox.min.fromArray(min)
    worldBox.max.fromArray(max)
    worldBox.applyMatrix4(room.matrixWorld)
    return { kind, min: worldBox.min.toArray() as CollisionPoint, max: worldBox.max.toArray() as CollisionPoint }
  })
  const cameraBounds = architectureBounds(architecture)
  const displays = new Map<string, Display>()
  const picker = createProductPicker(architecture)
  const eyes = new Vector3()
  const direction = new Vector3()
  const aim = new Vector3()
  const pointerHit = new Vector3()
  const sight = new Raycaster()

  function canReach(selection: ProductSelection, point: Vector3, surfaceTolerance = 0.0001) {
    eyes.fromArray(player.position)
    eyes.y += 1.60
    direction.subVectors(point, eyes)
    const distance = direction.length()
    if (distance > interactionRange || distance <= 1e-6) return false
    sight.set(eyes, direction.divideScalar(distance))
    sight.far = distance + surfaceTolerance
    return picker.pick(sight) === selection
  }

  function visible(display: Display) {
    // Keyboard selection has no cursor hit, so sample the display itself.
    for (const height of [0.5, 0.25, 0.75]) {
      display.bounds.getCenter(aim)
      aim.y = MathUtils.lerp(display.bounds.min.y, display.bounds.max.y, height)
      if (canReach(display.selection, aim, 0.06)) return true
    }
    return false
  }

  const shop: ConnectedShop = {
    room: architecture, products, playerBounds, cameraBounds, displays,
    pick(ray) {
      if (!inNexTech(player.position)) return null
      const selection = picker.pick(ray, pointerHit)
      return selection && canReach(selection, pointerHit) ? selection : null
    },
    nearby: () => inNexTech(player.position) ? Array.from(displays.values()).filter(visible) : [],
  }
  return {
    shop,
    register(display: Display) {
      picker.register(display.object, display.selection)
      displays.set(display.selection.displayLocationId, display)
    },
    clear() { picker.clearDisplays(); displays.clear() },
  }
}

export default function ConnectedNexTech({ player, products, surfacesRef, onReady, onChanged, onStatus, pausePreparation }: {
  player: PlayerTransform
  products: readonly ProductDefinition[]
  surfacesRef: RefObject<SharedSurfaces | null>
  onReady: (shop: ConnectedShop | null) => void
  onChanged: () => void
  onStatus: (message: string) => void
  pausePreparation: () => boolean
}) {
  const get = useThree(state => state.get)
  const [prepared, setPrepared] = useState<{
    connect: ReturnType<typeof connectShop>; environment: Texture
  } | null>(null)

  useEffect(() => {
    const { gl, scene, camera, invalidate } = get()
    const abort = new AbortController()
    const { signal } = abort
    let disposeShop: (() => void) | undefined
    let releaseLights: (() => void) | undefined
    let detach: (() => void) | undefined
    onStatus('Preparing NexTech…')
    void (async () => {
      const images = await loadSurfaceImages(surfacesRef.current)
      signal.throwIfAborted()
      const showroom = buildShowroom(images, Math.min(4, gl.capabilities.getMaxAnisotropy()) || 1, true)
      disposeShop = showroom.dispose
      const room = new Group()
      room.name = 'Connected NexTech'
      const staging = new Scene()
      staging.add(showroom.zone)
      await uploadTextures(showroom.zone, gl, signal, pausePreparation)
      await paint()
      signal.throwIfAborted()
      const pendingShadows = gl.shadowMap.needsUpdate
      try {
        releaseLights = lightShowroom(staging, gl)
      } finally {
        gl.shadowMap.needsUpdate = pendingShadows
      }
      const environment = staging.environment!
      room.add(showroom.zone)
      room.position.fromArray(nexTechCentre)
      room.rotation.y = nexTechYaw
      const productGroup = new Group()
      room.add(productGroup)
      room.updateMatrixWorld(true)
      applyRoomLighting(showroom.zone, environment)
      await paint()
      signal.throwIfAborted()
      await gl.compileAsync(room, camera, scene)
      signal.throwIfAborted()
      const connect = connectShop(room, showroom.zone, productGroup, showroom.playerBoundaries, player)
      scene.add(room)
      detach = () => room.removeFromParent()
      setPrepared({ connect, environment })
      onReady(connect.shop)
      onChanged()
      invalidate()
    })().catch(error => {
      if (signal.aborted) return
      detach?.()
      releaseLights?.()
      releaseLights = undefined
      disposeShop?.()
      disposeShop = undefined
      onStatus('NexTech could not open. Switch experiences to try again.')
      if (import.meta.env.DEV) console.error(error)
    })
    return () => {
      abort.abort()
      onReady(null)
      detach?.()
      // Display materials reference the probe until their own effect detaches them.
      releaseLights?.()
      disposeShop?.()
    }
  }, [get, onChanged, onReady, onStatus, pausePreparation, player, surfacesRef])

  useEffect(() => {
    if (!prepared) return
    const { gl, camera, scene, invalidate } = get()
    const { connect, environment } = prepared
    const { shop } = connect
    const materials = new Map<MeshStandardMaterial, MeshStandardMaterial>()
    const release = loadShowroomDisplays(products, (object, selection, product) => {
      shop.products.add(object)
      object.updateWorldMatrix(true, true)
      const bounds = new Box3().setFromObject(object)
      shop.cameraBounds.push(bounds)
      connect.register({ object, selection, product, bounds })
      onChanged()
      invalidate()
    }, onStatus, () => {}, async (display, signal) => {
      applyRoomLighting(display, environment, materials)
      await uploadTextures(display, gl, signal, pausePreparation)
      while (pausePreparation() && !signal.aborted) await paint()
      signal.throwIfAborted()
      await gl.compileAsync(display, camera, scene)
    })
    return () => {
      shop.products.clear()
      shop.cameraBounds.splice(shop.cameraBounds.length - shop.displays.size)
      connect.clear()
      for (const material of materials.values()) material.dispose()
      release()
      onChanged()
      invalidate()
    }
  }, [get, onChanged, onStatus, pausePreparation, prepared, products])

  return null
}
