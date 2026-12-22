import { requestApi } from './transport.ts'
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
  invalidate: (matches: (path: string) => boolean) => void
  cacheSize: () => number
}>

type CacheEntry = Readonly<{
  value: unknown
  expiresAt: number
}>

type InFlight = {
  path: string
  forced: boolean
  controller: AbortController
  result: Promise<unknown>
  consumers: number
}

const DEFAULT_BASE_PATH = '/api/v1'
const DEFAULT_TIMEOUT_MS = 8000
const DEFAULT_MAX_CACHE_ENTRIES = 32
const MAX_IN_FLIGHT = 32
const DEFAULT_CACHE_TTL_MS = 15_000
const MAX_SAFE_TITLE_LENGTH = 200
const RETRYABLE_STATUS_CODES = new Set([408, 429, 502, 503, 504])
const RELATIVE_PATH_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/
const CACHE_CONTROL_DIRECTIVE_RE = /([!#$%&'*+\-.^_`|~0-9a-zA-Z]+)(?:\s*=\s*(?:"((?:\\.|[^"\\])*)"|([^,\s"]*)))?/g
const MAX_AGE_INT_RE = /^\d+$/

let nextOriginSequence = 0
const responseOriginSequences = new WeakMap<object, number>()

/** Returns the monotonic request-start sequence assigned when this response was fetched from network. */
export function getResponseSequence(value: unknown): number | undefined {
  return value !== null && typeof value === 'object' ? responseOriginSequences.get(value) : undefined
}

/**
 * Computes the safe internal cache TTL allowed by a response Cache-Control header.
 * Returns 0 when the response forbids caching or requires revalidation without conditional HTTP support.
 * Positive max-age values can only constrain the configured application TTL, never extend it.
 */
export function resolveCacheControlTtlMs(headerValue: string | null, configuredTtlMs: number): number {
  if (configuredTtlMs <= 0 || !headerValue) return Math.max(0, configuredTtlMs)
  let effectiveTtlMs = configuredTtlMs
  for (const match of headerValue.matchAll(CACHE_CONTROL_DIRECTIVE_RE)) {
    const name = match[1].toLowerCase()
    const rawValue = match[2] !== undefined ? match[2].replace(/\\(.)/g, '$1') : match[3]
    if (name === 'no-store' || name === 'private' || name === 'no-cache') return 0
    if (name === 'max-age') {
      if (rawValue === undefined || !MAX_AGE_INT_RE.test(rawValue)) return 0
      const seconds = Number(rawValue)
      if (!Number.isSafeInteger(seconds) || seconds <= 0) return 0
      effectiveTtlMs = Math.min(effectiveTtlMs, seconds * 1000)
    }
  }
  return effectiveTtlMs
}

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

function supersededError() {
  return new ApiError({
    status: 0, code: 'request_superseded', title: 'Catalogue data is being refreshed. Please try again.', retryable: true,
  })
}

export function createApiClient(config?: ApiClientConfig): ApiClient {
  const basePath = normalizeRelativeBasePath(config?.basePath ?? DEFAULT_BASE_PATH)
  const fetcher = config?.fetcher ?? globalThis.fetch
  const defaultTimeoutMs = config?.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS
  const maxCacheEntries = Math.max(0, Math.floor(config?.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES))
  const defaultCacheTtlMs = Math.max(0, config?.defaultCacheTtlMs ?? DEFAULT_CACHE_TTL_MS)
  const now = config?.now ?? (() => Date.now())
  const cache = new Map<string, CacheEntry>()
  const inFlight = new Map<string, InFlight>()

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

  function retire(key: string, operation: InFlight, reason?: Error) {
    if (inFlight.get(key) !== operation) return
    inFlight.delete(key)
    operation.controller.abort(reason)
  }

  function invalidate(matches: (path: string) => boolean) {
    for (const path of cache.keys()) {
      if (matches(path.slice(basePath.length))) cache.delete(path)
    }
    for (const [key, operation] of inFlight) {
      if (matches(operation.path.slice(basePath.length))) retire(key, operation, supersededError())
    }
  }

  async function fetchValidated<T>(requestPath: string, validate: ResponseValidator<T>, signal: AbortSignal) {
    try {
      const response = await requestApi(fetcher, requestPath, {
        method: 'GET',
        headers: { Accept: 'application/json, application/problem+json' },
        credentials: 'same-origin',
        cache: 'no-store',
        signal,
      })
      const requestId = readRequestId(response.headers)
      if (!response.ok) throw await parseErrorResponse(response, requestId)
      let raw: unknown
      try {
        raw = await response.json()
      } catch {
        throw new ApiError({
          status: response.status,
          code: 'invalid_response',
          title: 'Server returned invalid JSON.',
          requestId,
        })
      }
      return {
        value: validate(raw, { status: response.status, requestId }),
        cacheControl: response.headers.get('cache-control'),
      }
    } catch (error) {
      if (signal.aborted) throw signal.reason
      if (isApiError(error)) throw error
      throw new ApiError({
        status: 0,
        code: 'network_error',
        title: 'Unable to reach the catalogue service.',
        retryable: true,
      })
    }
  }

  function startRequest<T>(
    key: string, path: string, requestPath: string, validate: ResponseValidator<T>, ttlMs: number, forced: boolean,
  ): InFlight {
    const controller = new AbortController()
    const { signal } = controller
    const originSequence = ++nextOriginSequence
    const result = new Promise<Awaited<ReturnType<typeof fetchValidated<T>>>>((resolve, reject) => {
      const onAbort = () => reject(signal.reason)
      signal.addEventListener('abort', onAbort, { once: true })
      void fetchValidated(requestPath, validate, signal).then(resolve, reject).finally(() => {
        signal.removeEventListener('abort', onAbort)
      })
    }).then(({ value, cacheControl }) => {
      if (signal.aborted) throw signal.reason
      if (value !== null && typeof value === 'object') {
        responseOriginSequences.set(value, originSequence)
      }
      const effectiveTtlMs = resolveCacheControlTtlMs(cacheControl, ttlMs)
      if (effectiveTtlMs > 0 && inFlight.get(key) === operation) writeCache(path, value, effectiveTtlMs)
      return value
    }).finally(() => {
      if (inFlight.get(key) === operation) inFlight.delete(key)
    })
    const operation: InFlight = { path, forced, controller, result, consumers: 0 }
    inFlight.set(key, operation)
    return operation
  }

  function subscribe<T>(key: string, operation: InFlight, options?: ApiRequestOptions): Promise<T> {
    operation.consumers++
    return new Promise<T>((resolve, reject) => {
      const signal = options?.signal
      const timeoutMs = options?.timeoutMs ?? defaultTimeoutMs
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const finish = () => {
        if (settled) return false
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', cancel)
        if (--operation.consumers === 0) retire(key, operation)
        return true
      }
      const cancel = () => {
        if (finish()) reject(createAbortError(signal?.reason))
      }
      signal?.addEventListener('abort', cancel, { once: true })
      if (signal?.aborted) cancel()
      if (!settled && Number.isFinite(timeoutMs) && timeoutMs > 0) {
        timer = setTimeout(() => {
          if (finish()) reject(new ApiError({
            status: 0, code: 'request_timeout', title: 'Request timed out. Please try again.', retryable: true,
          }))
        }, timeoutMs)
      }
      void operation.result.then(value => {
        if (finish()) resolve(value as T)
      }, error => {
        if (finish()) reject(error)
      })
    })
  }

  async function getJson<T>(path: string, validate: ResponseValidator<T>, options?: ApiRequestOptions): Promise<T> {
    if (options?.signal?.aborted) throw createAbortError(options.signal.reason)
    if (options?.skipCache === true && options?.refreshCache === true) {
      throw new ApiError({
        status: 0,
        code: 'invalid_parameter',
        title: 'Cannot combine skipCache and refreshCache.',
        requestId: null,
        retryable: false,
      })
    }
    const requestPath = `${basePath}${assertRelativeRequestPath(path)}`
    const queryIndex = requestPath.indexOf('?')
    let canonicalPath = requestPath
    if (queryIndex >= 0) {
      // Sort parameter names without decoding the serialized cursor or reordering repeated values.
      const query = requestPath.slice(queryIndex + 1).split('&')
      const name = (parameter: string) => parameter.split('=', 1)[0]
      query.sort((a, b) => name(a) < name(b) ? -1 : name(a) > name(b) ? 1 : 0)
      canonicalPath = `${requestPath.slice(0, queryIndex)}?${query.join('&')}`
    }
    const ttlMs = options?.skipCache ? 0 : Math.max(0, options?.cacheTtlMs ?? defaultCacheTtlMs)
    const key = JSON.stringify([canonicalPath, ttlMs > 0])
    const forced = ttlMs > 0 && options?.refreshCache === true
    let operation = inFlight.get(key)

    if (forced && !operation?.forced) {
      cache.delete(canonicalPath)
      if (operation) retire(key, operation, supersededError())
      operation = undefined
    }
    if (ttlMs > 0 && !forced) {
      const cached = readCache<T>(canonicalPath)
      if (cached !== undefined) return cached
    }
    if (!operation && inFlight.size >= MAX_IN_FLIGHT) {
      throw new ApiError({
        status: 0, code: 'request_limit', title: 'Too many catalogue requests. Please try again.', retryable: true,
      })
    }
    return subscribe<T>(key, operation ?? startRequest(key, canonicalPath, requestPath, validate, ttlMs, forced), options)
  }

  return {
    getJson,
    clearCache: () => invalidate(() => true),
    invalidate,
    cacheSize: () => cache.size,
  }
}

export const apiClient = createApiClient()
