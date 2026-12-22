import {
  Box3, BoxGeometry, DoubleSide, Group, InstancedMesh, Matrix4, Mesh, MeshPhysicalMaterial, MeshStandardMaterial,
  PlaneGeometry,
} from 'three'
import type { PlayerTransform } from '../../player/playerCamera'
import { defaultPlayerCollisionDimensions } from '../../player/playerCollision'
import type { createExteriorBoundaries } from './exteriorBoundaries'
import { exteriorLayout } from './layout'

const settings = {
  plazaApproachDepth: 5.8,
  vestibuleApproachDepth: 3.2,
  closeDelay: 1300,
  maxSpeed: 4.8,
  acceleration: 24,
  shadowInterval: 1 / 24,
}
const { entrance } = exteriorLayout
const inner = entrance.dividerWidth / 2
const outer = entrance.x[1]
const width = outer - inner
const closedCentre = (inner + outer) / 2
const z = entrance.outerZ + entrance.railOffset
const depth = 0.09
const bottom = 0.025
const top = entrance.height - 0.09
const height = top - bottom
const middle = (top + bottom) / 2
const radius = defaultPlayerCollisionDimensions.radius + 0.035

type Bounds = ReturnType<ReturnType<typeof createExteriorBoundaries>['finish']>

export function buildEntranceDoors(bounds: Bounds, invalidate: () => void, refreshShadows: () => void) {
  const group = new Group()
  group.name = 'Automatic entrance doors'
  const box = new BoxGeometry()
  const glass = new PlaneGeometry(width - 0.11, height - 0.21)
  const bronze = new MeshStandardMaterial({ color: '#b29371', roughness: 0.33, metalness: 0.78 })
  const glazing = new MeshPhysicalMaterial({
    color: '#73918e', roughness: 0.12, metalness: 0, ior: 1.48,
    clearcoat: 0.7, clearcoatRoughness: 0.10, transparent: true, opacity: 0.36,
    side: DoubleSide, forceSinglePass: true, depthWrite: false,
  })
  const frame = new InstancedMesh(box, bronze, 8)
  frame.name = 'Sliding bronze frames'
  frame.castShadow = frame.receiveShadow = true
  // Its leaves translate along the rail. The whole entrance is a single draw.
  frame.frustumCulled = false
  group.add(frame)
  const tracks = new InstancedMesh(box, bronze, 4)
  tracks.name = 'Entrance rails and threshold guides'
  tracks.receiveShadow = true
  group.add(tracks)
  const matrix = new Matrix4()
  function bar(mesh: InstancedMesh, index: number, x: number, y: number, width: number, height: number, depth: number) {
    mesh.setMatrixAt(index, matrix.makeScale(width, height, depth).setPosition(x, y, z))
  }

  const lanes = [-1, 1].map((side, index) => {
    const pane = new Mesh(glass, glazing)
    pane.name = side < 0 ? 'West sliding glass' : 'East sliding glass'
    pane.receiveShadow = true
    group.add(pane)
    const min: [number, number, number] = [0, bottom, z - depth / 2]
    const max: [number, number, number] = [0, top, z + depth / 2]
    const camera = new Box3()
    bounds.player.push({ kind: 'door', min, max })
    bounds.camera.push(camera)
    // Recessed guide at paving level and a deeper overhead motor housing.
    bar(tracks, index * 2, side * outer, entrance.height - 0.04, width * 2 + 0.04, 0.10, 0.22)
    bar(tracks, index * 2 + 1, side * outer, 0.003, width * 2 + 0.04, 0.006, 0.12)
    return { side, index, pane, min, max, camera, offset: 0, speed: 0, open: false,
      timer: undefined as ReturnType<typeof setTimeout> | undefined }
  })

  let shadowElapsed = 0
  let revision = 0
  function place(lane: typeof lanes[number]) {
    const x = lane.side * (closedCentre + lane.offset)
    lane.pane.position.set(x, middle + 0.025, z)
    lane.min[0] = x - width / 2
    lane.max[0] = x + width / 2
    lane.camera.min.fromArray(lane.min)
    lane.camera.max.fromArray(lane.max)
    const i = lane.index * 4
    bar(frame, i, x - width / 2 + 0.035, middle, 0.07, height, depth)
    bar(frame, i + 1, x + width / 2 - 0.035, middle, 0.07, height, depth)
    bar(frame, i + 2, x, top - 0.0375, width - 0.14, 0.075, depth)
    bar(frame, i + 3, x, bottom + 0.065, width - 0.14, 0.13, depth)
  }
  lanes.forEach(place)

  return {
    group,
    glazing,
    get revision() { return revision },
    // The landing camera can scrub in either direction without running the
    // player proximity simulation or scheduling a delayed close.
    present(fraction: number, opacity: number) {
      // The 70 mm frame is already under the deep canopy shadow. Keep the
      // landing's static sun map independent of the moving leaves.
      frame.castShadow = false
      glazing.opacity = opacity
      const offset = width * Math.max(0, Math.min(1, fraction))
      if (lanes.every(lane => lane.offset === offset)) return
      for (const lane of lanes) {
        lane.offset = offset
        place(lane)
      }
      frame.instanceMatrix.needsUpdate = true
      revision++
    },
    update(player: PlayerTransform, delta: number) {
      frame.castShadow = true
      glazing.opacity = 0.36
      const [x, , playerZ] = player.position
      const dt = Math.min(delta, 1 / 30)
      let moving = false
      let changed = false
      for (const lane of lanes) {
        const relativeX = lane.side * x
        const nearTrack = Math.abs(playerZ - z) <= depth / 2 + radius
        const approaches = relativeX >= inner - radius && relativeX <= outer + radius &&
          playerZ >= z - settings.vestibuleApproachDepth && playerZ <= z + settings.plazaApproachDepth
        const occupied = nearTrack && relativeX >= inner - radius && relativeX <= outer + width + radius
        if (approaches || occupied) {
          clearTimeout(lane.timer)
          lane.timer = undefined
          lane.open = true
        } else if (lane.open && lane.timer === undefined) {
          lane.timer = setTimeout(() => {
            lane.timer = undefined
            lane.open = false
            invalidate()
          }, settings.closeDelay)
        }

        const target = lane.open ? width : 0
        const remaining = target - lane.offset
        if (!remaining && !lane.speed) continue
        const desired = Math.sign(remaining) *
          Math.min(settings.maxSpeed, Math.sqrt(2 * settings.acceleration * Math.abs(remaining)))
        const maxStep = settings.acceleration * dt
        lane.speed += Math.max(-maxStep, Math.min(maxStep, desired - lane.speed))
        let next = Math.max(0, Math.min(width, lane.offset + lane.speed * dt))
        if ((target - lane.offset) * (target - next) <= 0 && Math.sign(lane.speed) === Math.sign(remaining)) next = target

        // Check the strip swept by the leading edge plus the player radius.
        // A leaf may retreat from someone already standing beside its trailing edge.
        const edge = next > lane.offset ? outer : inner
        const sweepMin = edge + Math.min(lane.offset, next)
        const sweepMax = edge + Math.max(lane.offset, next)
        if (next !== lane.offset && nearTrack && relativeX >= sweepMin - radius && relativeX <= sweepMax + radius) {
          lane.speed = 0
          continue
        }
        if (next !== lane.offset) {
          lane.offset = next
          place(lane)
          changed = true
        }
        if (next === target) lane.speed = 0
        else moving = true
      }
      if (changed) {
        revision++
        frame.instanceMatrix.needsUpdate = true
        shadowElapsed += dt
      }
      if (shadowElapsed > 0 && (!moving || shadowElapsed >= settings.shadowInterval)) {
        refreshShadows()
        shadowElapsed = 0
      }
      if (moving) invalidate()
    },
    dispose() {
      for (const lane of lanes) clearTimeout(lane.timer)
      frame.dispose()
      tracks.dispose()
      box.dispose()
      glass.dispose()
      bronze.dispose()
      glazing.dispose()
    },
  }
}
