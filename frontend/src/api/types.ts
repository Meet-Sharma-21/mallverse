export const HEALTH_STATUSES = ['live', 'ready'] as const
export type HealthStatus = (typeof HEALTH_STATUSES)[number]

export const MALL_STATUSES = ['active'] as const
export type MallStatus = (typeof MALL_STATUSES)[number]

export const STORE_STATUSES = ['active', 'planned'] as const
export type StoreStatus = (typeof STORE_STATUSES)[number]

export const PRODUCT_SORTS = ['product_code_asc', 'name_asc', 'price_asc', 'price_desc'] as const
export type ProductSort = (typeof PRODUCT_SORTS)[number]

export const MEDIA_KINDS = ['image', 'model_3d', 'video'] as const
export type MediaKind = (typeof MEDIA_KINDS)[number]

export const CURRENCY_CODES = ['INR', 'USD', 'EUR', 'GBP'] as const
export type CurrencyCode = (typeof CURRENCY_CODES)[number]

export type HealthResponse = Readonly<{
  status: HealthStatus
}>

export type MallSummary = Readonly<{
  slug: string
  name: string
  status: MallStatus
  currency: CurrencyCode
  timezone: string
}>

export type MallListResponse = Readonly<{
  items: readonly MallSummary[]
}>

export type FloorSummary = Readonly<{
  code: string
  ordinal: number
  name: string
  active_store_count: number
  planned_store_count: number
}>

export type FloorListResponse = Readonly<{
  mall_slug: string
  items: readonly FloorSummary[]
}>

export type StoreFloorRef = Readonly<{
  code: string
  ordinal: number
  name: string
}>

export type StoreSummary = Readonly<{
  slug: string
  name: string
  status: StoreStatus
  floor: StoreFloorRef
  published_product_count: number
}>

export type StoreListResponse = Readonly<{
  mall_slug: string
  items: readonly StoreSummary[]
}>

export type Price = Readonly<{
  amount_minor: number
  currency: CurrencyCode
}>

export type Availability = Readonly<{
  in_stock: boolean
  available_quantity: number
}>

export type MediaSummary = Readonly<{
  kind: MediaKind
  asset_key: string
  licence_ref: string
  alt_text: string | null
  sort_order: number
}>

export type VariantSummary = Readonly<{
  listing_id: string
  sku: string
  label: string
  attributes: Readonly<Record<string, unknown>>
  price: Price
  availability: Availability | null
  media: readonly MediaSummary[]
}>

export type CategoryRef = Readonly<{
  slug: string
  name: string
}>

export type ProductStoreRef = Readonly<{
  slug: string
  name: string
  floor_code: string
}>

export type ProductDetailStoreRef = Readonly<{
  slug: string
  name: string
  floor_code: string
  floor_name: string
}>

export type ProductSummary = Readonly<{
  listing_id: string
  product_code: string
  name: string
  description: string | null
  category: CategoryRef
  store: ProductStoreRef
  price: Price
  availability: Availability
  variant_count: number
  default_variant_sku: string
  primary_media: MediaSummary | null
}>

export type PaginationMeta = Readonly<{
  limit: number
  has_more: boolean
  next_cursor: string | null
}>

export type ProductListResponse = Readonly<{
  mall_slug: string
  items: readonly ProductSummary[]
  pagination: PaginationMeta
}>

export type ProductDetailResponse = Readonly<{
  mall_slug: string
  store: ProductDetailStoreRef
  category: CategoryRef
  product_code: string
  name: string
  description: string | null
  price: Price
  availability: Availability | null
  media: readonly MediaSummary[]
  variants: readonly VariantSummary[]
}>

export type VariantListResponse = Readonly<{
  mall_slug: string
  store_slug: string
  product_code: string
  items: readonly VariantSummary[]
}>

export type ProblemDetails = Readonly<{
  type: string
  title: string
  status: number
  code: string
  request_id: string
}>

export type ApiErrorOptions = Readonly<{
  status: number
  code: string
  title: string
  requestId?: string | null
  retryable?: boolean
  cause?: unknown
}>

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly title: string
  readonly requestId: string | null
  readonly retryable: boolean

  constructor(options: ApiErrorOptions) {
    super(options.title, options.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = 'ApiError'
    this.status = options.status
    this.code = options.code
    this.title = options.title
    this.requestId = options.requestId ?? null
    this.retryable = options.retryable ?? false
  }
}

export type ApiRequestOptions = Readonly<{
  signal?: AbortSignal
  timeoutMs?: number
  /** Bypass cache reads and writes for this request. Cannot be combined with refreshCache. */
  skipCache?: boolean
  /** Invalidate cache and replace any ordinary in-flight request. Cannot be combined with skipCache. */
  refreshCache?: boolean
  cacheTtlMs?: number
}>

export type ListStoresOptions = ApiRequestOptions & Readonly<{
  floor?: string
  status?: StoreStatus
}>

export type ListProductsOptions = ApiRequestOptions & Readonly<{
  q?: string
  category?: string
  store?: string
  inStock?: boolean
  sort?: ProductSort
  limit?: number
  cursor?: string
}>
