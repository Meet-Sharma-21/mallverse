import { ApiError, type ApiRequestOptions } from './types.ts'
import { isProblemDetails, type ValidationContext } from './validators.ts'

export type ResponseValidator<T> = (raw: unknown, context: ValidationContext) => T

export type ApiClientConfig = Readonly<{
  basePath?: string
  fetcher?: typeof fetch
  defaultTimeoutMs?: number
  maxCacheEntries?: number
  defaultCacheTtlMs?: number
  now?: () => number
}>

export type ApiClient = Readonly<{
  getJson: <T>(path: string, validate: ResponseValidator<T>, options?: ApiRequestOptions) => Promise<T>
  clearCache: () => void
  cacheSize: () => number
}>

type CacheEntry = Readonly<{
  value: unknown
  expiresAt: number
}>

const DEFAULT_BASE_PATH = '/api/v1'
const DEFAULT_TIMEOUT_MS = 8000
const DEFAULT_MAX_CACHE_ENTRIES = 32
const DEFAULT_CACHE_TTL_MS = 15_000
const MAX_SAFE_TITLE_LENGTH = 200
const RETRYABLE_STATUS_CODES = new Set([408, 429, 502, 503, 504])
const RELATIVE_PATH_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/

function normalizeRelativeBasePath(basePath: string): string {
  const trimmed = basePath.trim()
  if (
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\') ||
    RELATIVE_PATH_SCHEME_RE.test(trimmed)
  ) {
    throw new Error('API client basePath must be a safe root-relative path.')
  }
  return trimmed.length > 1 && trimmed.endsWith('/') ? trimmed.slice(0, -1) : trimmed
}

function assertRelativeRequestPath(path: string): string {
  if (
    !path.startsWith('/') ||
    path.startsWith('//') ||
    path.includes('\\') ||
    RELATIVE_PATH_SCHEME_RE.test(path)
  ) {
    throw new ApiError({
      status: 0,
      code: 'invalid_parameter',
      title: 'API request path must remain relative.',
      requestId: null,
      retryable: false,
    })
  }
  return path
}

function createAbortError(reason?: unknown): Error {
  if (reason instanceof Error) return reason
  if (typeof DOMException !== 'undefined') return new DOMException('Request aborted', 'AbortError')
  const error = new Error('Request aborted')
  error.name = 'AbortError'
  return error
}

function readRequestId(headers: Headers): string | null {
  const raw = headers.get('x-request-id')?.trim()
  return raw ? raw : null
}

function isRetryableStatus(status: number): boolean {
  return RETRYABLE_STATUS_CODES.has(status)
}

function defaultCodeForStatus(status: number): string {
  if (status === 404) return 'not_found'
  if (status === 422) return 'invalid_request'
  if (status === 503) return 'service_not_ready'
  return `http_${status}`
}

function defaultTitleForStatus(status: number): string {
  switch (status) {
    case 400:
    case 422:
      return 'Invalid request parameters.'
    case 404:
      return 'Requested resource was not found.'
    case 408:
      return 'Request timed out. Please try again.'
    case 429:
      return 'Too many requests. Please try again shortly.'
    case 502:
    case 503:
    case 504:
      return 'Catalogue service is temporarily unavailable.'
    default:
      return 'Catalogue request failed.'
  }
}

function sanitizeProblemTitle(title: string, fallbackStatus: number): string {
  const compact = title.replace(/\s+/g, ' ').trim()
  if (!compact) return defaultTitleForStatus(fallbackStatus)
  return compact.length > MAX_SAFE_TITLE_LENGTH ? `${compact.slice(0, MAX_SAFE_TITLE_LENGTH - 1)}…` : compact
}

async function parseErrorResponse(response: Response, requestId: string | null): Promise<ApiError> {
  const contentType = response.headers.get('content-type')?.toLowerCase() ?? ''
  if (contentType.includes('application/problem+json') || contentType.includes('application/json')) {
    try {
      const payload = await response.json()
      if (isProblemDetails(payload)) {
        return new ApiError({
          status: payload.status,
          code: payload.code,
          title: sanitizeProblemTitle(payload.title, response.status),
          requestId: payload.request_id || requestId,
          retryable: isRetryableStatus(payload.status),
        })
      }
    } catch {
      // Fall through to safe status-based ApiError without exposing raw response text.
    }
  }

  return new ApiError({
    status: response.status,
    code: defaultCodeForStatus(response.status),
    title: defaultTitleForStatus(response.status),
    requestId,
    retryable: isRetryableStatus(response.status),
  })
}

export function isApiError(value: unknown): value is ApiError {
  return value instanceof ApiError
}

export function createApiClient(config?: ApiClientConfig): ApiClient {
  const basePath = normalizeRelativeBasePath(config?.basePath ?? DEFAULT_BASE_PATH)
  const fetcher = config?.fetcher ?? globalThis.fetch
  const defaultTimeoutMs = config?.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS
  const maxCacheEntries = Math.max(0, Math.floor(config?.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES))
  const defaultCacheTtlMs = Math.max(0, config?.defaultCacheTtlMs ?? DEFAULT_CACHE_TTL_MS)
  const now = config?.now ?? (() => Date.now())
  const cache = new Map<string, CacheEntry>()

  function readCache<T>(key: string): T | undefined {
    const entry = cache.get(key)
    if (!entry) return undefined
    if (entry.expiresAt <= now()) {
      cache.delete(key)
      return undefined
    }
    // Refresh insertion order for bounded LRU eviction.
    cache.delete(key)
    cache.set(key, entry)
    return entry.value as T
  }

  function writeCache(key: string, value: unknown, ttlMs: number): void {
    if (maxCacheEntries <= 0 || ttlMs <= 0) return
    if (cache.has(key)) {
      cache.delete(key)
    } else if (cache.size >= maxCacheEntries) {
      const oldestKey = cache.keys().next().value
      if (oldestKey !== undefined) cache.delete(oldestKey)
    }
    cache.set(key, { value, expiresAt: now() + ttlMs })
  }

  async function getJson<T>(
    path: string,
    validate: ResponseValidator<T>,
    options?: ApiRequestOptions,
  ): Promise<T> {
    const callerSignal = options?.signal
    if (callerSignal?.aborted) {
      throw createAbortError(callerSignal.reason)
    }

    const requestPath = `${basePath}${assertRelativeRequestPath(path)}`
    const ttlMs = options?.skipCache ? 0 : Math.max(0, options?.cacheTtlMs ?? defaultCacheTtlMs)
    const cacheKey = `GET ${requestPath}`

    if (ttlMs > 0) {
      if (options?.refreshCache) cache.delete(cacheKey)
      else {
        const cached = readCache<T>(cacheKey)
        if (cached !== undefined) return cached
      }
    }

    const requestController = new AbortController()
    let didTimeout = false
    const timeoutMs = options?.timeoutMs ?? defaultTimeoutMs
    let timeoutId: ReturnType<typeof setTimeout> | undefined
    let abortListener: (() => void) | undefined

    if (callerSignal) {
      abortListener = () => requestController.abort(callerSignal.reason)
      callerSignal.addEventListener('abort', abortListener, { once: true })
    }

    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timeoutId = setTimeout(() => {
        didTimeout = true
        requestController.abort()
      }, timeoutMs)
    }

    try {
      const response = await fetcher(requestPath, {
        method: 'GET',
        headers: { Accept: 'application/json, application/problem+json' },
        credentials: 'same-origin',
        signal: requestController.signal,
      })

      const requestId = readRequestId(response.headers)
      if (!response.ok) {
        throw await parseErrorResponse(response, requestId)
      }

      let rawPayload: unknown
      try {
        rawPayload = await response.json()
      } catch {
        throw new ApiError({
          status: response.status,
          code: 'invalid_response',
          title: 'Server returned invalid JSON.',
          requestId,
          retryable: false,
        })
      }

      if (callerSignal?.aborted) {
        throw createAbortError(callerSignal.reason)
      }

      const validated = validate(rawPayload, { status: response.status, requestId })
      writeCache(cacheKey, validated, ttlMs)
      return validated
    } catch (error) {
      if (callerSignal?.aborted) {
        throw createAbortError(callerSignal.reason)
      }
      if (didTimeout) {
        throw new ApiError({
          status: 0,
          code: 'request_timeout',
          title: 'Request timed out. Please try again.',
          requestId: null,
          retryable: true,
        })
      }
      if (isApiError(error)) {
        throw error
      }
      throw new ApiError({
        status: 0,
        code: 'network_error',
        title: 'Unable to reach the catalogue service.',
        requestId: null,
        retryable: true,
      })
    } finally {
      if (timeoutId !== undefined) clearTimeout(timeoutId)
      if (callerSignal && abortListener) callerSignal.removeEventListener('abort', abortListener)
    }
  }

  return {
    getJson,
    clearCache: () => cache.clear(),
    cacheSize: () => cache.size,
  }
}

export const apiClient = createApiClient()
