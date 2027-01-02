import { useSyncExternalStore } from 'react'
import { canLockBrowserSession, checkShoppingCustomer, withBrowserSessionLock } from '../account/session.ts'
import { createShoppingApi } from './shoppingApi.ts'
import {
  createShoppingController,
  SHOPPING_CHANNEL_NAME,
  type BroadcastChannelLike,
  type LockManagerLike,
} from './shoppingController.ts'
import { guestKey, guestMarkerKey } from './shopping.ts'

function resolveLocks(): LockManagerLike | null {
  if (typeof navigator === 'undefined') return null
  const candidate = (navigator as Navigator & { locks?: LockManagerLike }).locks
  return candidate && typeof candidate.request === 'function' ? candidate : null
}

function createBrowserChannel(): BroadcastChannelLike | null {
  if (typeof BroadcastChannel === 'undefined') return null
  return new BroadcastChannel(SHOPPING_CHANNEL_NAME)
}

export const shopping = createShoppingController({
  storage: {
    read: () => localStorage.getItem(guestKey),
    write: raw => localStorage.setItem(guestKey, raw),
    readMarker: () => localStorage.getItem(guestMarkerKey),
    writeMarker: raw => localStorage.setItem(guestMarkerKey, raw),
    removeMarker: () => localStorage.removeItem(guestMarkerKey),
  },
  api: createShoppingApi(fetch),
  locks: resolveLocks(),
  createChannel: createBrowserChannel,
  sessionGuard: {
    canWrite: canLockBrowserSession,
    run: withBrowserSessionLock,
    checkCustomer: checkShoppingCustomer,
  },
  isOnline: () => (typeof navigator === 'undefined' ? true : navigator.onLine),
})

export function useShopping() {
  return useSyncExternalStore(shopping.subscribe, shopping.snapshot)
}
