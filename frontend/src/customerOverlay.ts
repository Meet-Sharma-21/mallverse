import { createContext } from 'react'

// An open customer dialog suspends movement and product auto-rotation without
// changing the current route, selected product or mounted renderer.
export type Overlay = 'account' | 'bag' | null
export const CustomerOverlay = createContext<Overlay>(null)
