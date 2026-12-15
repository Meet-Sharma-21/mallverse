import type { ComponentProps } from 'react'
import type { Scene } from 'three'
import { PlayerMovementControls } from '../../player/PlayerMovementControls'
import type { NexTechPlayerBoundary } from './playerBoundaries'

function readBoundaries(scene: Scene): readonly NexTechPlayerBoundary[] | undefined {
  return scene.getObjectByName('NexTech')?.userData.playerCollisionBoundaries
}

export function ShowroomMovement(props: Omit<ComponentProps<typeof PlayerMovementControls>, 'readBoundaries'>) {
  return <PlayerMovementControls {...props} readBoundaries={readBoundaries} />
}
