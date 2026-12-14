export type PlayerInputState = {
  right: number
  forward: number
  sprint: boolean
}

const directionKeys = new Set([
  'KeyW', 'ArrowUp', 'KeyS', 'ArrowDown', 'KeyA', 'ArrowLeft', 'KeyD', 'ArrowRight',
])
const sprintKeys = new Set(['ShiftLeft', 'ShiftRight'])
const formControls = 'input, textarea, select, button, [role="textbox"], [role="combobox"], [role="listbox"], [role="spinbutton"], [role="slider"], [role="checkbox"], [role="radio"], [role="switch"]'

function insideFormControl(event: Event) {
  return event.composedPath().some(target =>
    target instanceof HTMLElement && (target.isContentEditable || target.matches(formControls)))
}

/** Starts disabled. The owner enables input while it controls the player. */
export function createPlayerInput(host: Window = window, onChange?: () => void, onClear?: () => void) {
  const document = host.document
  const controller = new AbortController()
  const { signal } = controller
  const held = new Set<string>()
  let enabled = false

  function clear() {
    held.clear()
    onClear?.()
  }

  function keyDown(event: KeyboardEvent) {
    if (!enabled || document.hidden) return
    if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey ||
      event.altKey || insideFormControl(event)) {
      clear()
      return
    }
    const directional = directionKeys.has(event.code)
    if (!directional && !sprintKeys.has(event.code)) return
    if (directional) event.preventDefault()
    // A repeat can come from a key that was held before input was cleared.
    if (!event.repeat && !held.has(event.code)) {
      held.add(event.code)
      onChange?.()
    }
  }

  host.addEventListener('keydown', keyDown, { signal })
  host.addEventListener('keyup', event => {
    if (held.delete(event.code)) onChange?.()
  }, { signal, capture: true })
  host.addEventListener('blur', clear, { signal })
  document.addEventListener('visibilitychange', clear, { signal })
  document.addEventListener('focusin', event => {
    if (insideFormControl(event)) clear()
  }, { signal, capture: true })

  return {
    read(out: PlayerInputState) {
      out.right = Number(held.has('KeyD') || held.has('ArrowRight')) -
        Number(held.has('KeyA') || held.has('ArrowLeft'))
      out.forward = Number(held.has('KeyW') || held.has('ArrowUp')) -
        Number(held.has('KeyS') || held.has('ArrowDown'))
      out.sprint = held.has('ShiftLeft') || held.has('ShiftRight')
      return out
    },
    setEnabled(next: boolean) {
      enabled = next && !signal.aborted
      if (!enabled) clear()
    },
    clear,
    dispose() {
      controller.abort()
      enabled = false
      clear()
    },
  }
}
