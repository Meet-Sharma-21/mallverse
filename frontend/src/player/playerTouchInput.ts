import type { PlayerInputState } from './playerInput'

const deadZone = 0.12

/** Each control owns one pointer. A second finger can operate the other control or the canvas. */
export function bindPlayerTouchInput(controls: HTMLElement, onChange: () => void) {
  const stick = controls.querySelector<HTMLElement>('.zone-joystick')
  const thumb = controls.querySelector<HTMLElement>('.zone-joystick-thumb')
  const sprint = controls.querySelector<HTMLButtonElement>('.zone-sprint')
  if (!stick || !thumb || !sprint) return
  const listeners = new AbortController()
  const { signal } = listeners
  let stickId: number | null = null
  let sprintId: number | null = null
  let sprintKey: string | null = null
  let centerX = 0, centerY = 0, radius = 1
  let right = 0, forward = 0

  const moveStick = (x: number, y: number) => {
    const distance = Math.hypot(x, y)
    const visual = distance ? Math.min(radius / distance, 1) : 0
    thumb.style.transform = `translate(${x * visual}px, ${y * visual}px)`
    // Remap the remaining radial travel to 0–1 after the centre dead zone.
    const strength = (Math.min(1, distance / radius) - deadZone) / (1 - deadZone)
    const scale = strength > 0 ? strength / distance : 0
    const nextRight = x * scale, nextForward = -y * scale
    if (nextRight === right && nextForward === forward) return
    right = nextRight
    forward = nextForward
    onChange()
  }

  const updateSprint = () => {
    sprint.dataset.held = String(sprintId !== null || sprintKey !== null)
    onChange()
  }

  function release(element: HTMLElement, id: number | null) {
    if (id !== null && element.hasPointerCapture(id)) element.releasePointerCapture(id)
  }

  const endStick = (event: PointerEvent) => {
    if (event.pointerId !== stickId) return
    stickId = null
    release(stick, event.pointerId)
    moveStick(0, 0)
  }

  const endSprint = (event: PointerEvent) => {
    if (event.pointerId !== sprintId) return
    sprintId = null
    release(sprint, event.pointerId)
    updateSprint()
  }

  const clear = () => {
    const previousStick = stickId, previousSprint = sprintId
    const wasActive = !!(right || forward || sprintId !== null || sprintKey !== null)
    stickId = sprintId = null
    sprintKey = null
    release(stick, previousStick)
    release(sprint, previousSprint)
    moveStick(0, 0)
    sprint.dataset.held = 'false'
    return wasActive
  }

  stick.addEventListener('pointerdown', event => {
    if (event.pointerType !== 'touch' || stickId !== null) return
    event.preventDefault()
    const bounds = stick.getBoundingClientRect()
    centerX = bounds.left + bounds.width / 2
    centerY = bounds.top + bounds.height / 2
    radius = Math.max(1, bounds.width * 0.32)
    stickId = event.pointerId
    stick.setPointerCapture(stickId)
    moveStick(event.clientX - centerX, event.clientY - centerY)
  }, { signal })
  stick.addEventListener('pointermove', event => {
    if (stickId === event.pointerId) moveStick(event.clientX - centerX, event.clientY - centerY)
  }, { signal })
  sprint.addEventListener('pointerdown', event => {
    if (event.pointerType !== 'touch' || sprintId !== null) return
    event.preventDefault()
    sprintId = event.pointerId
    sprint.setPointerCapture(sprintId)
    updateSprint()
  }, { signal })
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    stick.addEventListener(event, endStick, { signal })
    sprint.addEventListener(event, endSprint, { signal })
  }
  sprint.addEventListener('keydown', event => {
    if (event.code !== 'Space' && event.code !== 'Enter') return
    event.preventDefault()
    event.stopPropagation()
    if (event.repeat || sprintKey !== null) return
    sprintKey = event.code
    updateSprint()
  }, { signal })
  sprint.addEventListener('keyup', event => {
    if (event.code !== sprintKey) return
    sprintKey = null
    updateSprint()
  }, { signal })
  sprint.addEventListener('blur', () => {
    if (sprintKey === null) return
    sprintKey = null
    updateSprint()
  }, { signal })

  return {
    merge(state: PlayerInputState) {
      // Keep keyboard directions deterministic when both input types are used.
      if (!state.right && !state.forward) {
        state.right = right
        state.forward = forward
      }
      state.sprint ||= sprintId !== null || sprintKey !== null
    },
    clear,
    dispose() {
      listeners.abort()
      clear()
    },
  }
}
