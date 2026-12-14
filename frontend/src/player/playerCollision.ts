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

/** The unpadded axis-aligned bounds of one solid in the zone's coordinates. */
export type PlayerCollisionBoundary<Kind extends string = string> = Readonly<{
  kind: Kind
  min: CollisionPoint
  max: CollisionPoint
}>
