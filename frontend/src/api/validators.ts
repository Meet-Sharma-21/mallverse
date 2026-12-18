import { premiumPreviewMode, premiumPreviewRoute } from '../products/premiumPreview.ts'
import {
  ApiError,
  HEALTH_STATUSES,
  MALL_STATUSES,
  MEDIA_KINDS,
  PRODUCT_SORTS,
  STORE_STATUSES,
  type Availability,
  type CategoryRef,
  type CurrencyCode,
  type FloorListResponse,
  type FloorSummary,
  type HealthResponse,
  type HealthStatus,
  type MallListResponse,
  type MallStatus,
  type MallSummary,
  type MediaKind,
  type MediaSummary,
  type PaginationMeta,
  type Price,
  type ProblemDetails,
  type ProductDetailResponse,
  type ProductDetailStoreRef,
  type ProductListResponse,
  type ProductSort,
  type ProductStoreRef,
  type ProductSummary,
  type StoreFloorRef,
  type StoreListResponse,
  type StoreStatus,
  type StoreSummary,
  type VariantListResponse,
  type VariantSummary,
} from './types.ts'

export type ValidationContext = Readonly<{
  status?: number
  requestId?: string | null
}>

export type AssetKeyValidationOptions = Readonly<{
  allowPremiumPreview?: boolean
}>

export type ResolveAssetUrlOptions = AssetKeyValidationOptions & Readonly<{
  baseUrl?: string
}>

type PlainRecord = Readonly<Record<string, unknown>>

const ISO_CURRENCY_RE = /^[A-Z]{3}$/
const URI_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/
const UNSAFE_BASE_SCHEME_RE = /^(?:javascript|data|vbscript):/i
const PREMIUM_PREVIEW_SEGMENT = premiumPreviewRoute.replace(/\/+$/, '').toLowerCase()

function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function failValidation(context?: ValidationContext): never {
  throw new ApiError({
    status: context?.status ?? 0,
    code: 'invalid_response',
    title: 'Server response did not match the expected contract.',
    requestId: context?.requestId ?? null,
    retryable: false,
  })
}

export function isRecord(value: unknown): value is PlainRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isHealthStatus(value: unknown): value is HealthStatus {
  return typeof value === 'string' && (HEALTH_STATUSES as readonly string[]).includes(value)
}

export function isMallStatus(value: unknown): value is MallStatus {
  return typeof value === 'string' && (MALL_STATUSES as readonly string[]).includes(value)
}

export function isStoreStatus(value: unknown): value is StoreStatus {
  return typeof value === 'string' && (STORE_STATUSES as readonly string[]).includes(value)
}

export function isProductSort(value: unknown): value is ProductSort {
  return typeof value === 'string' && (PRODUCT_SORTS as readonly string[]).includes(value)
}

export function isMediaKind(value: unknown): value is MediaKind {
  return typeof value === 'string' && (MEDIA_KINDS as readonly string[]).includes(value)
}

export function isCurrencyCode(value: unknown): value is CurrencyCode {
  return typeof value === 'string' && ISO_CURRENCY_RE.test(value)
}

export function isPremiumPreviewActive(): boolean {
  const env = (import.meta as { env?: { DEV?: boolean; MODE?: string } }).env
  return Boolean(env?.DEV && env.MODE === premiumPreviewMode)
}

/** Accept only safe relative asset keys rooted under the app assets path. */
export function isSafeAssetKey(value: unknown, options?: AssetKeyValidationOptions): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) return false
  if (hasControlCharacters(value)) return false
  if (value.startsWith('/') || value.includes('\\') || value.includes('?') || value.includes('#')) return false
  if (URI_SCHEME_RE.test(value)) return false

  const allowPremiumPreview = options?.allowPremiumPreview ?? isPremiumPreviewActive()
  const segments = value.split('/')

  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index]
    if (!segment || segment === '.' || segment === '..') return false

    let decoded: string
    try {
      decoded = decodeURIComponent(segment)
    } catch {
      return false
    }

    if (
      decoded === '.' ||
      decoded === '..' ||
      decoded.includes('/') ||
      decoded.includes('\\') ||
      decoded.includes(':') ||
      hasControlCharacters(decoded)
    ) {
      return false
    }

    if (!allowPremiumPreview && decoded.toLowerCase() === PREMIUM_PREVIEW_SEGMENT) {
      return false
    }
  }

  return true
}

/** Resolve a validated relative asset key against Vite's BASE_URL safely. */
export function resolveAssetUrl(assetKey: string, options?: ResolveAssetUrlOptions): string {
  if (!isSafeAssetKey(assetKey, options)) {
    throw new ApiError({
      status: 0,
      code: 'unsafe_asset_key',
      title: 'Asset reference failed safety validation.',
      requestId: null,
      retryable: false,
    })
  }

  const rawBase = options?.baseUrl ?? ((import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/')
  const trimmedBase = rawBase.trim()
  if (!trimmedBase || UNSAFE_BASE_SCHEME_RE.test(trimmedBase)) {
    throw new ApiError({
      status: 0,
      code: 'unsafe_asset_key',
      title: 'Application asset base URL is unsafe.',
      requestId: null,
      retryable: false,
    })
  }

  const normalizedBase = trimmedBase.endsWith('/') ? trimmedBase : `${trimmedBase}/`
  return `${normalizedBase}${assetKey}`
}

export function isProblemDetails(value: unknown): value is ProblemDetails {
  if (!isRecord(value)) return false
  return (
    typeof value.type === 'string' &&
    value.type.length > 0 &&
    typeof value.title === 'string' &&
    value.title.length > 0 &&
    typeof value.code === 'string' &&
    value.code.length > 0 &&
    typeof value.request_id === 'string' &&
    value.request_id.length > 0 &&
    typeof value.status === 'number' &&
    Number.isSafeInteger(value.status) &&
    value.status >= 100 &&
    value.status <= 599
  )
}

function readRecord(value: unknown, ctx?: ValidationContext): PlainRecord {
  if (!isRecord(value)) failValidation(ctx)
  return value
}

function readArray(value: unknown, ctx?: ValidationContext): readonly unknown[] {
  if (!Array.isArray(value)) failValidation(ctx)
  return value
}

function readString(value: unknown, ctx?: ValidationContext): string {
  if (typeof value !== 'string') failValidation(ctx)
  return value
}

function readNonEmptyString(value: unknown, ctx?: ValidationContext): string {
  if (typeof value !== 'string' || value.length === 0) failValidation(ctx)
  return value
}

function readNullableString(value: unknown, ctx?: ValidationContext): string | null {
  if (value === null) return null
  return readString(value, ctx)
}

function readBoolean(value: unknown, ctx?: ValidationContext): boolean {
  if (typeof value !== 'boolean') failValidation(ctx)
  return value
}

function readInteger(
  value: unknown,
  ctx?: ValidationContext,
  bounds?: Readonly<{ min?: number; max?: number }>,
): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) failValidation(ctx)
  if (bounds?.min !== undefined && value < bounds.min) failValidation(ctx)
  if (bounds?.max !== undefined && value > bounds.max) failValidation(ctx)
  return value
}

function readCurrencyCode(value: unknown, ctx?: ValidationContext): CurrencyCode {
  if (!isCurrencyCode(value)) failValidation(ctx)
  return value
}

function parsePrice(value: unknown, ctx?: ValidationContext): Price {
  const record = readRecord(value, ctx)
  return {
    amount_minor: readInteger(record.amount_minor, ctx, { min: 0 }),
    currency: readCurrencyCode(record.currency, ctx),
  }
}

function parseAvailability(value: unknown, ctx?: ValidationContext): Availability {
  const record = readRecord(value, ctx)
  return {
    in_stock: readBoolean(record.in_stock, ctx),
    available_quantity: readInteger(record.available_quantity, ctx, { min: 0 }),
  }
}

function parseMediaSummary(value: unknown, ctx?: ValidationContext): MediaSummary {
  const record = readRecord(value, ctx)
  if (!isMediaKind(record.kind)) failValidation(ctx)
  if (!isSafeAssetKey(record.asset_key)) failValidation(ctx)
  return {
    kind: record.kind,
    asset_key: record.asset_key,
    licence_ref: readNonEmptyString(record.licence_ref, ctx),
    alt_text: readNullableString(record.alt_text, ctx),
    sort_order: readInteger(record.sort_order, ctx, { min: 0 }),
  }
}

function parseCategoryRef(value: unknown, ctx?: ValidationContext): CategoryRef {
  const record = readRecord(value, ctx)
  return {
    slug: readNonEmptyString(record.slug, ctx),
    name: readNonEmptyString(record.name, ctx),
  }
}

function parseProductStoreRef(value: unknown, ctx?: ValidationContext): ProductStoreRef {
  const record = readRecord(value, ctx)
  return {
    slug: readNonEmptyString(record.slug, ctx),
    name: readNonEmptyString(record.name, ctx),
    floor_code: readNonEmptyString(record.floor_code, ctx),
  }
}

function parseProductDetailStoreRef(value: unknown, ctx?: ValidationContext): ProductDetailStoreRef {
  const record = readRecord(value, ctx)
  return {
    slug: readNonEmptyString(record.slug, ctx),
    name: readNonEmptyString(record.name, ctx),
    floor_code: readNonEmptyString(record.floor_code, ctx),
    floor_name: readNonEmptyString(record.floor_name, ctx),
  }
}

function parseVariantSummary(value: unknown, ctx?: ValidationContext): VariantSummary {
  const record = readRecord(value, ctx)
  return {
    listing_id: readNonEmptyString(record.listing_id, ctx),
    sku: readNonEmptyString(record.sku, ctx),
    label: readNonEmptyString(record.label, ctx),
    attributes: readRecord(record.attributes, ctx),
    price: parsePrice(record.price, ctx),
    availability: record.availability == null ? null : parseAvailability(record.availability, ctx),
    media: readArray(record.media, ctx).map(item => parseMediaSummary(item, ctx)),
  }
}

function parsePaginationMeta(value: unknown, ctx?: ValidationContext): PaginationMeta {
  const record = readRecord(value, ctx)
  const limit = readInteger(record.limit, ctx, { min: 1, max: 100 })
  const hasMore = readBoolean(record.has_more, ctx)
  const nextCursor = record.next_cursor === null ? null : readNonEmptyString(record.next_cursor, ctx)
  if (hasMore && nextCursor === null) failValidation(ctx)
  return {
    limit,
    has_more: hasMore,
    next_cursor: nextCursor,
  }
}

export function parseHealthResponse(
  raw: unknown,
  ctx?: ValidationContext,
  expectedStatus?: HealthStatus,
): HealthResponse {
  const record = readRecord(raw, ctx)
  if (!isHealthStatus(record.status)) failValidation(ctx)
  if (expectedStatus !== undefined && record.status !== expectedStatus) failValidation(ctx)
  return { status: record.status }
}

function parseMallSummary(value: unknown, ctx?: ValidationContext): MallSummary {
  const record = readRecord(value, ctx)
  if (!isMallStatus(record.status)) failValidation(ctx)
  return {
    slug: readNonEmptyString(record.slug, ctx),
    name: readNonEmptyString(record.name, ctx),
    status: record.status,
    currency: readCurrencyCode(record.currency, ctx),
    timezone: readNonEmptyString(record.timezone, ctx),
  }
}

export function parseMallListResponse(raw: unknown, ctx?: ValidationContext): MallListResponse {
  const record = readRecord(raw, ctx)
  return {
    items: readArray(record.items, ctx).map(item => parseMallSummary(item, ctx)),
  }
}

function parseFloorSummary(value: unknown, ctx?: ValidationContext): FloorSummary {
  const record = readRecord(value, ctx)
  return {
    code: readNonEmptyString(record.code, ctx),
    ordinal: readInteger(record.ordinal, ctx),
    name: readNonEmptyString(record.name, ctx),
    active_store_count: readInteger(record.active_store_count, ctx, { min: 0 }),
    planned_store_count: readInteger(record.planned_store_count, ctx, { min: 0 }),
  }
}

export function parseFloorListResponse(raw: unknown, ctx?: ValidationContext): FloorListResponse {
  const record = readRecord(raw, ctx)
  return {
    mall_slug: readNonEmptyString(record.mall_slug, ctx),
    items: readArray(record.items, ctx).map(item => parseFloorSummary(item, ctx)),
  }
}

function parseStoreFloorRef(value: unknown, ctx?: ValidationContext): StoreFloorRef {
  const record = readRecord(value, ctx)
  return {
    code: readNonEmptyString(record.code, ctx),
    ordinal: readInteger(record.ordinal, ctx),
    name: readNonEmptyString(record.name, ctx),
  }
}

function parseStoreSummary(value: unknown, ctx?: ValidationContext): StoreSummary {
  const record = readRecord(value, ctx)
  if (!isStoreStatus(record.status)) failValidation(ctx)
  return {
    slug: readNonEmptyString(record.slug, ctx),
    name: readNonEmptyString(record.name, ctx),
    status: record.status,
    floor: parseStoreFloorRef(record.floor, ctx),
    published_product_count: readInteger(record.published_product_count, ctx, { min: 0 }),
  }
}

export function parseStoreListResponse(raw: unknown, ctx?: ValidationContext): StoreListResponse {
  const record = readRecord(raw, ctx)
  return {
    mall_slug: readNonEmptyString(record.mall_slug, ctx),
    items: readArray(record.items, ctx).map(item => parseStoreSummary(item, ctx)),
  }
}

function parseProductSummary(value: unknown, ctx?: ValidationContext): ProductSummary {
  const record = readRecord(value, ctx)
  return {
    listing_id: readNonEmptyString(record.listing_id, ctx),
    product_code: readNonEmptyString(record.product_code, ctx),
    name: readNonEmptyString(record.name, ctx),
    description: readNullableString(record.description, ctx),
    category: parseCategoryRef(record.category, ctx),
    store: parseProductStoreRef(record.store, ctx),
    price: parsePrice(record.price, ctx),
    availability: parseAvailability(record.availability, ctx),
    variant_count: readInteger(record.variant_count, ctx, { min: 1 }),
    default_variant_sku: readNonEmptyString(record.default_variant_sku, ctx),
    primary_media: record.primary_media === null ? null : parseMediaSummary(record.primary_media, ctx),
  }
}

export function parseProductListResponse(raw: unknown, ctx?: ValidationContext): ProductListResponse {
  const record = readRecord(raw, ctx)
  return {
    mall_slug: readNonEmptyString(record.mall_slug, ctx),
    items: readArray(record.items, ctx).map(item => parseProductSummary(item, ctx)),
    pagination: parsePaginationMeta(record.pagination, ctx),
  }
}

export function parseProductDetailResponse(raw: unknown, ctx?: ValidationContext): ProductDetailResponse {
  const record = readRecord(raw, ctx)
  return {
    mall_slug: readNonEmptyString(record.mall_slug, ctx),
    store: parseProductDetailStoreRef(record.store, ctx),
    category: parseCategoryRef(record.category, ctx),
    product_code: readNonEmptyString(record.product_code, ctx),
    name: readNonEmptyString(record.name, ctx),
    description: readNullableString(record.description ?? null, ctx),
    price: parsePrice(record.price, ctx),
    availability: record.availability == null ? null : parseAvailability(record.availability, ctx),
    media: readArray(record.media, ctx).map(item => parseMediaSummary(item, ctx)),
    variants: readArray(record.variants, ctx).map(item => parseVariantSummary(item, ctx)),
  }
}

export function parseVariantListResponse(raw: unknown, ctx?: ValidationContext): VariantListResponse {
  const record = readRecord(raw, ctx)
  return {
    mall_slug: readNonEmptyString(record.mall_slug, ctx),
    store_slug: readNonEmptyString(record.store_slug, ctx),
    product_code: readNonEmptyString(record.product_code, ctx),
    items: readArray(record.items, ctx).map(item => parseVariantSummary(item, ctx)),
  }
}
