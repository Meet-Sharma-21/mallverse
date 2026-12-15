import type { RefObject } from 'react'
import './player-touch.css'

export function PlayerTouchControls({ controlsRef, enabled }: {
  controlsRef: RefObject<HTMLDivElement | null>
  enabled: boolean
}) {
  return (
    <div ref={controlsRef} className="zone-touch-controls" data-player-touch-controls
      role="group" aria-label="Touch movement controls" hidden={!enabled}>
      <div className="zone-joystick" aria-hidden="true">
        <span className="zone-joystick-thumb">Move</span>
      </div>
      <button className="zone-sprint" type="button" aria-label="Hold to sprint">Sprint</button>
    </div>
  )
}
