type RefreshEvent = 'refresh' | 'offline'

export function createCommerceRefresh(invalidate: () => void, initiallyOnline: boolean) {
  let online = initiallyOnline
  let epoch = 0
  let revision = 0
  const listeners = new Set<(event: RefreshEvent) => void>()

  function publish(event: RefreshEvent) {
    if (event === 'refresh') epoch++
    invalidate()
    for (const listener of listeners) listener(event)
  }

  return {
    isOnline: () => online,
    epoch: () => epoch,
    nextRevision: () => ++revision,
    refresh: () => publish(online ? 'refresh' : 'offline'),
    setOnline(next: boolean) {
      if (online === next) return
      online = next
      publish(online ? 'refresh' : 'offline')
    },
    subscribe(listener: (event: RefreshEvent) => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}
