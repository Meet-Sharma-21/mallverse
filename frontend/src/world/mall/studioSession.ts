import type { InspectionProps } from '../../products/ProductScene'

let nextSession = 0

export function createStudioSession() {
  const listeners = new Set<() => void>()
  let prepared = false
  let props: InspectionProps | null = null
  return {
    id: ++nextSession,
    read: () => props,
    isPrepared: () => prepared,
    markPrepared: () => { prepared = true },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    publish(next: InspectionProps | null) {
      props = next
      listeners.forEach(listener => listener())
    },
  }
}
export type StudioSession = ReturnType<typeof createStudioSession>

