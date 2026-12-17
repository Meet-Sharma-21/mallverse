export type PlayerCollisionDimensions = Readonly<{
  radius: number
  height: number
}>

/** Standing body dimensions in metres, measured upward from the player's feet. */
export const defaultPlayerCollisionDimensions: PlayerCollisionDimensions = {
  radius: 0.30,
  height: 1.78,
}

export type CollisionPoint = readonly [x: number, y: number, z: number]

/** Unpadded axis-aligned solid in zone coordinates. */
export type PlayerBoxBoundary<Kind extends string = string> = Readonly<{
  shape?: 'box'
  kind: Kind
  min: CollisionPoint
  max: CollisionPoint
}>

/** Vertical cylinder solid in zone coordinates. */
export type PlayerCircleBoundary<Kind extends string = string> = Readonly<{
  shape: 'circle'
  kind: Kind
  center: CollisionPoint
  radius: number
  minY: number
  maxY: number
}>

/** Yaw-rotated horizontal oriented bounding box in zone coordinates. */
export type PlayerObbBoundary<Kind extends string = string> = Readonly<{
  shape: 'obb'
  kind: Kind
  center: CollisionPoint
  halfExtents: readonly [hx: number, hz: number]
  yaw: number
  minY: number
  maxY: number
}>

export type PlayerCollisionBoundary<Kind extends string = string> =
  | PlayerBoxBoundary<Kind>
  | PlayerCircleBoundary<Kind>
  | PlayerObbBoundary<Kind>
