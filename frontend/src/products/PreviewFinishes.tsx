import { useThree } from '@react-three/fiber'
import { useLayoutEffect } from 'react'
import type { Group } from 'three'
import { applyPreviewFinishes } from './applyPreviewFinishes'

export default function PreviewFinishes({ id, model }: { id: string; model: Group }) {
  const invalidate = useThree(state => state.invalidate)
  useLayoutEffect(() => {
    const release = applyPreviewFinishes(id, model)
    invalidate()
    return release
  }, [id, model, invalidate])
  return null
}
