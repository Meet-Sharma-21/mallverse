export { ApiError, CURRENCY_CODES, HEALTH_STATUSES, MALL_STATUSES, MEDIA_KINDS, PRODUCT_SORTS, STORE_STATUSES } from './types.ts'
export type {
  ApiErrorOptions,
  ApiRequestOptions,
  Availability,
  CategoryRef,
  CurrencyCode,
  FloorListResponse,
  FloorSummary,
  HealthResponse,
  HealthStatus,
  ListProductsOptions,
  ListStoresOptions,
  MallListResponse,
  MallStatus,
  MallSummary,
  MediaKind,
  MediaSummary,
  PaginationMeta,
  Price,
  ProblemDetails,
  ProductDetailResponse,
  ProductDetailStoreRef,
  ProductListResponse,
  ProductSort,
  ProductStoreRef,
  ProductSummary,
  StoreFloorRef,
  StoreListResponse,
  StoreStatus,
  StoreSummary,
  VariantListResponse,
  VariantSummary,
} from './types.ts'

export { apiClient, createApiClient, getResponseSequence, isApiError, resolveCacheControlTtlMs } from './client.ts'
export type { ApiClient, ApiClientConfig, ResponseValidator } from './client.ts'

export {
  isCurrencyCode,
  isHealthStatus,
  isMallStatus,
  isMediaKind,
  isPremiumPreviewActive,
  isProblemDetails,
  isProductSort,
  isSafeAssetKey,
  isStoreStatus,
  resolveAssetUrl,
} from './validators.ts'
export type { AssetKeyValidationOptions, ResolveAssetUrlOptions, ValidationContext } from './validators.ts'

export {
  createCatalogueApi,
  getHealthLive,
  getHealthReady,
  getProductDetail,
  listFloors,
  listMalls,
  listProducts,
  listProductVariants,
  listStores,
} from './catalogue.ts'
export type { CatalogueApi } from './catalogue.ts'
