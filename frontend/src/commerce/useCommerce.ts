import { createContext, useContext } from 'react'
import type { StoreSummary } from '../api/index.ts'
import type { CommerceState, ProductCommerceView } from './catalogueState.ts'
import type { createCommerceRefresh } from './commerceRefresh.ts'

export type CommerceContextValue = Readonly<{
  state: CommerceState
  retry: () => void
  refresh: ReturnType<typeof createCommerceRefresh>
  getProductView: (productCode: string, storeSlug?: string) => ProductCommerceView
  getStore: (storeSlug: string) => StoreSummary | undefined
}>

export const CommerceContext = createContext<CommerceContextValue | null>(null)

export function useCommerce(): CommerceContextValue {
  const ctx = useContext(CommerceContext)
  if (!ctx) {
    throw new Error('useCommerce must be used inside a CommerceProvider.')
  }
  return ctx
}
