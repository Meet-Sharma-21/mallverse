import { Box3, InstancedMesh, Matrix4, Mesh, Ray, Vector3, type Object3D } from 'three'

export type ProductCameraPose = Readonly<{
  position: Vector3
  target: Vector3
  fov: number
  near: number
}>

const up = new Vector3(0, 1, 0)
const clearance = 0.032
const near = 0.015
const fov = 50

export function architectureBounds(architecture: Object3D, ignore?: Object3D) {
  const boxes: Box3[] = []
  const instance = new Matrix4()
  const world = new Matrix4()
  architecture.updateWorldMatrix(true, true)
  function visit(object: Object3D) {
    if (!object.visible || object === ignore) return
    for (const child of object.children) visit(child)
    // Each graphic in the signage atlas already has a solid, instanced backing.
    if (!(object instanceof Mesh) || object.name === 'NexTech retail signage') return
    const geometry = object.geometry
    if (!geometry.boundingBox) geometry.computeBoundingBox()
    if (!geometry.boundingBox) return
    if (object instanceof InstancedMesh) {
      // Use each instance's bounds, so a shelf or wall batch doesn't fill the entire aisle.
      for (let index = 0; index < object.count; index++) {
        object.getMatrixAt(index, instance)
        world.multiplyMatrices(object.matrixWorld, instance)
        boxes.push(geometry.boundingBox.clone().applyMatrix4(world))
      }
    } else {
      boxes.push(geometry.boundingBox.clone().applyMatrix4(object.matrixWorld))
    }
  }
  visit(architecture)
  return boxes
}

export function fitProductCamera(display: Object3D, architecture: Object3D, products: Object3D, aspect: number,
  canReach: (pose: ProductCameraPose, clear: (from: Vector3, to: Vector3) => boolean) => boolean,
  ignore?: Object3D,
) {
  const bounds = new Box3().setFromObject(display, true)
  if (bounds.isEmpty() || !(aspect > 0)) return null
  const target = bounds.getCenter(new Vector3())
  const dimensions = bounds.getSize(new Vector3())
  const front = new Vector3(0, 0, 1).transformDirection(display.matrixWorld)
  const obstacles = architectureBounds(architecture, ignore)
  const cameraObstacles = [...obstacles, bounds].map(box => box.clone().expandByScalar(clearance))
  const checkedProducts = new Set([display])
  const ray = new Ray()
  const intersection = new Vector3()
  const segment = new Vector3()
  const hitProduct = new Vector3()

  function crosses(from: Vector3, to: Vector3, boxes: Box3[]) {
    segment.subVectors(to, from)
    const length = segment.length()
    if (length <= 1e-8) return false
    ray.set(from, segment.divideScalar(length))
    return boxes.some(box => box.containsPoint(from) ||
      (ray.intersectBox(box, intersection) !== null && from.distanceTo(intersection) < length))
  }

  function updateNeighbours() {
    // Sequential loading may add a neighbouring display after close-up entry.
    for (const other of products.children) {
      if (checkedProducts.has(other)) continue
      checkedProducts.add(other)
      const neighbour = new Box3().setFromObject(other)
      obstacles.push(neighbour)
      cameraObstacles.push(neighbour.clone().expandByScalar(clearance))
    }
  }

  function travelClear(from: Vector3, to: Vector3) {
    updateNeighbours()
    return !cameraObstacles.some(box => box.containsPoint(to)) && !crosses(from, to, cameraObstacles)
  }

  function isSafe(position: Vector3, previous = position) {
    if (!travelClear(previous, position)) return false
    // Check visibility up to the front of the model envelope. Its mounting hardware
    // can legitimately be behind the front surface or inside the envelope.
    ray.set(position, segment.subVectors(target, position).normalize())
    return ray.intersectBox(bounds, hitProduct) !== null && !crosses(position, hitProduct, obstacles)
  }

  const corners: Vector3[] = []
  for (const x of [bounds.min.x, bounds.max.x]) {
    for (const y of [bounds.min.y, bounds.max.y]) {
      for (const z of [bounds.min.z, bounds.max.z]) corners.push(new Vector3(x, y, z).sub(target))
    }
  }
  const tanVertical = Math.tan(fov * Math.PI / 360)
  // A higher angle keeps small products and the laptop keyboard readable.
  const elevation = dimensions.y < 0.15 || display.name === 'computing-laptop' ? 0.58 : 0.27
  const direction = new Vector3()
  const right = new Vector3()
  const vertical = new Vector3()
  for (const pitch of [elevation, elevation + 0.19, 0.15]) {
    for (const yaw of [0.16, -0.16, 0, 0.40, -0.40]) {
      direction.copy(front).applyAxisAngle(up, yaw).multiplyScalar(Math.cos(pitch))
      direction.y = Math.sin(pitch)
      right.crossVectors(up, direction).normalize()
      vertical.crossVectors(direction, right)
      const distance = Math.max(...corners.map(corner => corner.dot(direction) + Math.max(
        Math.abs(corner.dot(right)) / (tanVertical * aspect * 0.76),
        Math.abs(corner.dot(vertical)) / (tanVertical * 0.76),
        near + clearance,
      )))
      for (const multiplier of [1, 1.18, 1.38]) {
        const position = target.clone().addScaledVector(direction, distance * multiplier)
        const pose: ProductCameraPose = { position, target, fov, near }
        if (isSafe(position) && canReach(pose, travelClear)) {
          return { pose, isSafe, travelClear }
        }
      }
    }
  }
  return null
}
