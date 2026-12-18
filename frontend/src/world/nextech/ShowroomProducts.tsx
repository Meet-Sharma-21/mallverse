import { useThree } from '@react-three/fiber'
import { useEffect, type Dispatch, type SetStateAction } from 'react'
import { Group } from 'three'
import type { ProductDefinition } from '../../products/types'
import { loadShowroomDisplays } from './loadShowroomDisplays'
import { createProductPicker, type ProductSelection } from './productSelection'
import { bindShowroomPointer } from './showroomPointer'

export function ShowroomProducts({ products, onStatus, onAvailable, onHover, onSelect, onReady }: {
  products: readonly ProductDefinition[]
  onStatus: (message: string) => void
  onReady: (ready: readonly ProductDefinition[] | null) => void
  onAvailable: Dispatch<SetStateAction<ProductSelection[]>>
  onHover: (product: ProductSelection | null) => void
  onSelect: (product: ProductSelection | null) => void
}) {
  const get = useThree(state => state.get)
  useEffect(() => {
    const { scene, invalidate, gl } = get()
    const picker = createProductPicker(scene.getObjectByName('NexTech'))
    const stage = gl.domElement.closest<HTMLElement>('.zone-stage')
    const canPick = () => stage?.dataset.selectionLocked !== 'true'
    const unbindPointer = bindShowroomPointer(gl.domElement, () => get().camera, picker.pick, onHover, onSelect, canPick,
      () => stage?.dataset.perspective !== 'overview')
    const group = new Group()
    group.name = 'NexTech products'
    scene.add(group)
    const releaseDisplays = loadShowroomDisplays(products, (display, selection) => {
      group.add(display)
      picker.register(display, selection)
      onAvailable(previous => [...previous, selection])
      invalidate()
    }, onStatus, () => onReady(products))
    return () => {
      unbindPointer()
      picker.clear()
      onReady(null)
      onAvailable([])
      onSelect(null)
      group.removeFromParent()
      releaseDisplays()
      invalidate()
    }
  }, [get, onAvailable, onHover, onReady, onSelect, onStatus, products])
  return null
}
