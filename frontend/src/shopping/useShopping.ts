import { createContext, useSyncExternalStore } from 'react'
import { createShoppingSession } from './session.ts'
import { guestKey } from './shopping.ts'

export const ShoppingOpen = createContext(false)

export const shopping = createShoppingSession({
  read: () => localStorage.getItem(guestKey),
  write: raw => localStorage.setItem(guestKey, raw),
})

export function useShopping() {
  return useSyncExternalStore(shopping.subscribe, shopping.snapshot)
}
