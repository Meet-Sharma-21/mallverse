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
import { invalidateMallCatalogue } from '../api/catalogue.ts'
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
import { createCommerceRefresh } from './commerceRefresh.ts'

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
  enabled = true,
  knownDescriptors = productCatalogue,
  source = defaultCatalogueSource,
}: {
  children: ReactNode
  enabled?: boolean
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
  const [refresh] = useState(() => createCommerceRefresh(() => invalidateMallCatalogue(CANONICAL_MALL_SLUG), navigator.onLine))

  useEffect(() => {
    descriptorsRef.current = knownDescriptors
    sourceRef.current = source
  }, [knownDescriptors, source])

  const dispatchLoad = useCallback(() => {
    activeControllerRef.current?.abort()
    const controller = new AbortController()
    activeControllerRef.current = controller
    const seq = ++requestSeqRef.current
    const fetchEpoch = refresh.epoch()
    const fetchRevision = refresh.nextRevision()

    void fetchMallCommerceSnapshot(sourceRef.current, {
      mallSlug: CANONICAL_MALL_SLUG,
      storeSlug: CANONICAL_STORE_SLUG,
      signal: controller.signal,
      productCodes: descriptorsRef.current.filter(item => item.storeId === CANONICAL_STORE_SLUG).map(item => item.id),
    })
      .then(snapshot => {
        if (controller.signal.aborted || seq !== requestSeqRef.current) return
        setState(previous => applyCommerceSuccess(previous, {
          ...snapshot,
          defaultSkuEpoch: fetchEpoch,
          defaultSkuRevision: fetchRevision,
        }, descriptorsRef.current))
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
      .finally(() => {
        if (activeControllerRef.current === controller) activeControllerRef.current = null
      })
  }, [refresh])

  useEffect(() => {
    const onOffline = () => refresh.setOnline(false)
    const onOnline = () => refresh.setOnline(true)
    window.addEventListener('offline', onOffline)
    window.addEventListener('online', onOnline)
    return () => {
      window.removeEventListener('offline', onOffline)
      window.removeEventListener('online', onOnline)
    }
  }, [refresh])

  useEffect(() => {
    if (!enabled) return
    const handleRefresh = (event: 'refresh' | 'offline') => {
      if (event === 'refresh') {
        setState(beginCommerceLoad)
        dispatchLoad()
      } else {
        activeControllerRef.current?.abort()
        activeControllerRef.current = null
        setState(previous => applyCommerceFailure(previous, new ApiError({
          status: 0, code: 'offline', title: 'Browser is offline.', retryable: true,
        })))
      }
    }
    const unsubscribe = refresh.subscribe(handleRefresh)
    if (refresh.isOnline()) dispatchLoad()
    else handleRefresh('offline')
    return () => {
      unsubscribe()
      activeControllerRef.current?.abort()
      activeControllerRef.current = null
    }
  }, [dispatchLoad, enabled, refresh])

  const retry = useCallback(() => {
    if (!activeControllerRef.current) refresh.refresh()
  }, [refresh])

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
    () => ({ state, retry, refresh, getProductView, getStore }),
    [getProductView, getStore, retry, refresh, state],
  )

  return <CommerceContext.Provider value={value}>{children}</CommerceContext.Provider>
}
