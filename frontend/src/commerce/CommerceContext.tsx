import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ApiError,
  isApiError,
  listFloors,
  listMalls,
  listProducts,
  listStores,
} from '../api/index.ts'
import { productCatalogue } from '../products/catalog.ts'
import type { ProductDefinition } from '../products/types.ts'
import {
  CANONICAL_MALL_SLUG,
  CANONICAL_STORE_SLUG,
  applyCommerceFailure,
  applyCommerceSuccess,
  beginCommerceLoad,
  createInitialCommerceState,
  fetchMallCommerceSnapshot,
  lookupStoreCommerce,
  presentProductCommerce,
  type CommerceCatalogueSource,
  type CommerceState,
} from './catalogueState.ts'
import { CommerceContext, type CommerceContextValue } from './useCommerce.ts'

const defaultCatalogueSource: CommerceCatalogueSource = {
  listMalls,
  listFloors,
  listStores,
  listProducts,
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

export function CommerceProvider({
  children,
  knownDescriptors = productCatalogue,
  source = defaultCatalogueSource,
}: {
  children: ReactNode
  knownDescriptors?: readonly ProductDefinition[]
  source?: CommerceCatalogueSource
}) {
  const [state, setState] = useState<CommerceState>(() =>
    beginCommerceLoad(createInitialCommerceState(CANONICAL_MALL_SLUG)),
  )
  const descriptorsRef = useRef(knownDescriptors)
  const sourceRef = useRef(source)
  const activeControllerRef = useRef<AbortController | null>(null)
  const requestSeqRef = useRef(0)

  useEffect(() => {
    descriptorsRef.current = knownDescriptors
    sourceRef.current = source
  }, [knownDescriptors, source])

  const dispatchLoad = useCallback((skipCache: boolean) => {
    activeControllerRef.current?.abort()
    const controller = new AbortController()
    activeControllerRef.current = controller
    const seq = ++requestSeqRef.current

    void fetchMallCommerceSnapshot(sourceRef.current, {
      mallSlug: CANONICAL_MALL_SLUG,
      storeSlug: CANONICAL_STORE_SLUG,
      signal: controller.signal,
      skipCache,
    })
      .then(snapshot => {
        if (controller.signal.aborted || seq !== requestSeqRef.current) return
        setState(previous => applyCommerceSuccess(previous, snapshot, descriptorsRef.current))
      })
      .catch(error => {
        if (controller.signal.aborted || isAbortError(error) || seq !== requestSeqRef.current) return
        const apiError = isApiError(error)
          ? error
          : new ApiError({
              status: 0,
              code: 'catalogue_unavailable',
              title: 'Live catalogue could not be loaded.',
              requestId: null,
              retryable: true,
            })
        setState(previous => applyCommerceFailure(previous, apiError))
      })
  }, [])

  useEffect(() => {
    dispatchLoad(false)
    return () => {
      activeControllerRef.current?.abort()
      activeControllerRef.current = null
    }
  }, [dispatchLoad])

  const retry = useCallback(() => {
    setState(previous => beginCommerceLoad(previous))
    dispatchLoad(true)
  }, [dispatchLoad])

  const getProductView = useCallback(
    (productCode: string, storeSlug = CANONICAL_STORE_SLUG) =>
      presentProductCommerce(state, productCode, storeSlug),
    [state],
  )

  const getStore = useCallback(
    (storeSlug: string) => lookupStoreCommerce(state, storeSlug),
    [state],
  )

  const value = useMemo<CommerceContextValue>(
    () => ({ state, retry, getProductView, getStore }),
    [getProductView, getStore, retry, state],
  )

  return <CommerceContext.Provider value={value}>{children}</CommerceContext.Provider>
}
