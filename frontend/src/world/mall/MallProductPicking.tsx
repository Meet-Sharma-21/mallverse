import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useRef } from 'react'
import type { PlayerTransform } from '../../player/playerCamera'
import type { ProductSelection } from '../nextech/productSelection'
import { bindShowroomPointer } from '../nextech/showroomPointer'
import type { ConnectedShop } from './ConnectedNexTech'

export function MallProductPicking({ shop, player, enabled, pointerLockPending, onHover, onSelect, onNearby }: {
  shop: ConnectedShop | null
  player: PlayerTransform
  enabled: boolean
  pointerLockPending: boolean
  onHover: (selection: ProductSelection | null) => void
  onSelect: (selection: ProductSelection) => void
  onNearby: (products: ReturnType<ConnectedShop['nearby']>) => void
}) {
  const get = useThree(state => state.get)
  const last = useRef({ x: Infinity, z: Infinity, count: -1, shop: null as ConnectedShop | null })
  useEffect(() => {
    if (!shop || !enabled) return
    return bindShowroomPointer(get().gl.domElement, () => get().camera, shop.pick,
      onHover, onSelect, () => !pointerLockPending, () => true)
  }, [enabled, get, onHover, onSelect, pointerLockPending, shop])

  useFrame(() => {
    if (!enabled) return
    const [x, , z] = player.position
    const previous = last.current
    const count = shop?.displays.size ?? 0
    if (previous.shop === shop && previous.count === count && Math.hypot(previous.x - x, previous.z - z) < 0.14) return
    previous.shop = shop
    previous.count = count
    previous.x = x
    previous.z = z
    onNearby(shop?.nearby() ?? [])
    onHover(null)
  })
  return null
}
