import { apiClient, type ApiClient, type ResponseValidator } from './client.ts'
import {
  ApiError,
  type ApiRequestOptions,
  type FloorListResponse,
  type HealthResponse,
  type ListProductsOptions,
  type ListStoresOptions,
  type MallListResponse,
  type ProductDetailResponse,
  type ProductListResponse,
  type StoreListResponse,
  type VariantListResponse,
} from './types.ts'
import {
  isProductSort,
  isStoreStatus,
  parseFloorListResponse,
  parseHealthResponse,
  parseMallListResponse,
  parseProductDetailResponse,
  parseProductListResponse,
  parseStoreListResponse,
  parseVariantListResponse,
  type ValidationContext,
} from './validators.ts'

const MIN_PAGE_LIMIT = 1
const MAX_PAGE_LIMIT = 100
const MAX_SEARCH_LENGTH = 80
const DEFAULT_PAGE_LIMIT = 24

function invalidParameter(title: string): never {
  throw new ApiError({
    status: 0,
    code: 'invalid_parameter',
    title,
    requestId: null,
    retryable: false,
  })
}

function encodePathSegment(value: string, parameterName: string): string {
  if (typeof value !== 'string') invalidParameter(`Invalid ${parameterName} parameter.`)
  const trimmed = value.trim()
  if (
    trimmed.length === 0 ||
    trimmed === '.' ||
    trimmed === '..' ||
    trimmed.includes('/') ||
    trimmed.includes('\\')
  ) {
    invalidParameter(`Invalid ${parameterName} parameter.`)
  }
  return encodeURIComponent(trimmed)
}

function appendTrimmedQuery(params: URLSearchParams, key: string, value: string | undefined): void {
  if (value === undefined) return
  if (typeof value !== 'string') invalidParameter(`Invalid ${key} query parameter.`)
  const trimmed = value.trim()
  if (trimmed.length > 0) params.set(key, trimmed)
}

function appendQuery(path: string, params: URLSearchParams): string {
  const queryString = params.toString()
  return queryString ? `${path}?${queryString}` : path
}

function validateScope<T>(validate: (raw: unknown, ctx?: ValidationContext) => T,
  matches: (value: T) => boolean): ResponseValidator<T> {
  return (raw, ctx) => {
    const value = validate(raw, ctx)
    if (!matches(value)) throw new ApiError({
      status: ctx.status ?? 0, code: 'invalid_response', title: 'Catalogue response did not match the requested resource.',
      requestId: ctx.requestId,
    })
    return value
  }
}

export function invalidateMallCatalogue(mall: string, client = apiClient) {
  const prefix = `/malls/${encodePathSegment(mall, 'mall')}/`
  client.invalidate(path => path === '/malls' || path.startsWith(prefix))
}

export type CatalogueApi = Readonly<{
  getHealthLive: (options?: ApiRequestOptions) => Promise<HealthResponse>
  getHealthReady: (options?: ApiRequestOptions) => Promise<HealthResponse>
  listMalls: (options?: ApiRequestOptions) => Promise<MallListResponse>
  listFloors: (mall: string, options?: ApiRequestOptions) => Promise<FloorListResponse>
  listStores: (mall: string, options?: ListStoresOptions) => Promise<StoreListResponse>
  listProducts: (mall: string, options?: ListProductsOptions) => Promise<ProductListResponse>
  getProductDetail: (
    mall: string,
    store: string,
    productCode: string,
    options?: ApiRequestOptions,
  ) => Promise<ProductDetailResponse>
  listProductVariants: (
    mall: string,
    store: string,
    productCode: string,
    options?: ApiRequestOptions,
  ) => Promise<VariantListResponse>
}>

export function createCatalogueApi(client: ApiClient = apiClient): CatalogueApi {
  async function getHealthLive(options?: ApiRequestOptions): Promise<HealthResponse> {
    return client.getJson(
      '/health/live',
      (raw, ctx) => parseHealthResponse(raw, ctx, 'live'),
      { ...options, skipCache: options?.skipCache ?? true },
    )
  }

  async function getHealthReady(options?: ApiRequestOptions): Promise<HealthResponse> {
    return client.getJson(
      '/health/ready',
      (raw, ctx) => parseHealthResponse(raw, ctx, 'ready'),
      { ...options, skipCache: options?.skipCache ?? true },
    )
  }

  async function listMalls(options?: ApiRequestOptions): Promise<MallListResponse> {
    return client.getJson('/malls', parseMallListResponse, options)
  }

  async function listFloors(mall: string, options?: ApiRequestOptions): Promise<FloorListResponse> {
    const safeMall = encodePathSegment(mall, 'mall')
    return client.getJson(`/malls/${safeMall}/floors`, validateScope(parseFloorListResponse, data => data.mall_slug === mall.trim()), options)
  }

  async function listStores(mall: string, options?: ListStoresOptions): Promise<StoreListResponse> {
    const safeMall = encodePathSegment(mall, 'mall')
    const params = new URLSearchParams()

    appendTrimmedQuery(params, 'floor', options?.floor)
    if (options?.status !== undefined) {
      if (!isStoreStatus(options.status)) invalidParameter('Store status must be active or planned.')
      params.set('status', options.status)
    }

    return client.getJson(appendQuery(`/malls/${safeMall}/stores`, params),
      validateScope(parseStoreListResponse, data => data.mall_slug === mall.trim()), options)
  }

  async function listProducts(mall: string, options?: ListProductsOptions): Promise<ProductListResponse> {
    const safeMall = encodePathSegment(mall, 'mall')
    const params = new URLSearchParams()

    if (options?.q !== undefined) {
      if (typeof options.q !== 'string') invalidParameter('Invalid search query parameter.')
      const trimmedQuery = options.q.trim()
      if (trimmedQuery.length > MAX_SEARCH_LENGTH) {
        invalidParameter(`Search query cannot exceed ${MAX_SEARCH_LENGTH} characters.`)
      }
      if (trimmedQuery.length > 0) params.set('q', trimmedQuery)
    }

    appendTrimmedQuery(params, 'category', options?.category)
    appendTrimmedQuery(params, 'store', options?.store)

    if (options?.inStock !== undefined) {
      if (typeof options.inStock !== 'boolean') invalidParameter('inStock must be a boolean value.')
      params.set('in_stock', String(options.inStock))
    }

    if (options?.sort !== undefined) {
      if (!isProductSort(options.sort)) invalidParameter('Unsupported product sort value.')
      if (options.sort !== 'product_code_asc') params.set('sort', options.sort)
    }

    if (options?.limit !== undefined) {
      if (
        typeof options.limit !== 'number' ||
        !Number.isInteger(options.limit) ||
        options.limit < MIN_PAGE_LIMIT ||
        options.limit > MAX_PAGE_LIMIT
      ) {
        invalidParameter(`Page limit must be an integer between ${MIN_PAGE_LIMIT} and ${MAX_PAGE_LIMIT}.`)
      }
      if (options.limit !== DEFAULT_PAGE_LIMIT) params.set('limit', String(options.limit))
    }

    if (options?.cursor !== undefined) {
      if (typeof options.cursor !== 'string') invalidParameter('Cursor must be a string value.')
      // Preserve opaque pagination cursors without trimming or altering tokens.
      if (options.cursor.length > 0) params.set('cursor', options.cursor)
    }

    return client.getJson(
      appendQuery(`/malls/${safeMall}/products`, params),
      validateScope(parseProductListResponse, data => data.mall_slug === mall.trim() &&
        (!params.has('store') || data.items.every(item => item.store.slug === params.get('store')))),
      options,
    )
  }

  async function getProductDetail(
    mall: string,
    store: string,
    productCode: string,
    options?: ApiRequestOptions,
  ): Promise<ProductDetailResponse> {
    const safeMall = encodePathSegment(mall, 'mall')
    const safeStore = encodePathSegment(store, 'store')
    const safeProductCode = encodePathSegment(productCode, 'productCode')
    return client.getJson(
      `/malls/${safeMall}/stores/${safeStore}/products/${safeProductCode}`,
      validateScope(parseProductDetailResponse, data => data.mall_slug === mall.trim() &&
        data.store.slug === store.trim() && data.product_code === productCode.trim()),
      options,
    )
  }

  async function listProductVariants(
    mall: string,
    store: string,
    productCode: string,
    options?: ApiRequestOptions,
  ): Promise<VariantListResponse> {
    const safeMall = encodePathSegment(mall, 'mall')
    const safeStore = encodePathSegment(store, 'store')
    const safeProductCode = encodePathSegment(productCode, 'productCode')
    return client.getJson(
      `/malls/${safeMall}/stores/${safeStore}/products/${safeProductCode}/variants`,
      validateScope(parseVariantListResponse, data => data.mall_slug === mall.trim() &&
        data.store_slug === store.trim() && data.product_code === productCode.trim()),
      options,
    )
  }

  return {
    getHealthLive,
    getHealthReady,
    listMalls,
    listFloors,
    listStores,
    listProducts,
    getProductDetail,
    listProductVariants,
  }
}

const defaultCatalogueApi = createCatalogueApi(apiClient)

export const {
  getHealthLive,
  getHealthReady,
  listMalls,
  listFloors,
  listStores,
  listProducts,
  getProductDetail,
  listProductVariants,
} = defaultCatalogueApi
