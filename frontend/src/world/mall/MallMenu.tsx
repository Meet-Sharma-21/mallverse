import { createPortal } from 'react-dom'
import type { PlayerPerspective } from '../../player/playerCamera'
import type { Graphics } from './MallExperience'

export function MallMenu({ settings, perspective, onPerspective, pointerLock, onPointerLock, quality, onQuality }: {
  settings: HTMLDivElement
  perspective: PlayerPerspective
  onPerspective: (value: PlayerPerspective) => void
  pointerLock: boolean
  onPointerLock: (value: boolean) => void
  quality: Graphics
  onQuality: (value: Graphics) => void
}) {
  return createPortal(
    <>
      <label>Camera
        <select aria-label="Camera" value={perspective} onChange={event => onPerspective(event.target.value as PlayerPerspective)}>
          <option value="third-person">Third person</option>
          <option value="first-person">First person</option>
        </select>
      </label>
      <label>Graphics
        <select aria-label="Graphics" value={quality} onChange={event => onQuality(event.target.value as Graphics)}>
          {['Auto', 'Low', 'Medium', 'High', 'Ultra'].map(name => <option key={name}>{name}</option>)}
        </select>
      </label>
      <details>
        <summary>Movement &amp; controls</summary>
        <p className="zone-keyboard-help">Move with WASD or the arrow keys. Hold Shift to run. Drag to look and press V to switch cameras. Scroll to zoom in third person.</p>
        <p className="zone-touch-help">Use the joystick to move and hold Sprint to run. Drag to look. Pinch to zoom in third person.</p>
        <p>Walk to NexTech on the west concourse. Select a display or use the nearby Inspect button to see a product up close.</p>
        <label className="mall-pointer-btn">
          <input type="checkbox" checked={pointerLock} onChange={event => onPointerLock(event.target.checked)} />
          Mouse look
        </label>
        {pointerLock && <p>Click the view to lock the pointer. Press Escape to unlock.</p>}
      </details>
    </>,
    settings,
  )
}
