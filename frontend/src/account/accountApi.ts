import { requestApi } from '../api/transport.ts'
import {
  cleanOptionalName,
  INDIAN_STATES,
  MAX_SAVED_ADDRESSES,
  normalizeAccountText,
  type AccountCustomer,
  type AddressDraft,
  type ProfileDraft,
  type SavedAddress,
} from './experience/accountModel.ts'
import {
  formatCountdown,
  isUuid,
  isValidMaskedPhone,
  mergeSignal,
  parseRetryAfterSeconds,
  validateMobileIdentity,
} from './otp.ts'

export { MAX_SAVED_ADDRESSES }

export const ACCOUNT_REQUEST_TIMEOUT_MS = 10000

export type CustomerProfile = Readonly<{
  id: string
  firstName: string | null
  lastName: string | null
  email: string | null
  maskedPhone: string | null
  emailVerified: boolean
  phoneVerified: boolean
  hasPassword: boolean
}>

export type ProfileUpdatePayload = Readonly<{
  first_name?: string | null
  last_name?: string | null
}>

export type AddressCreatePayload = Readonly<{
  recipient_name: string
  mobile: string
  house_number: string
  street: string
  locality: string
  landmark: string | null
  city: string
  state: string
  pin_code: string
  country_code: 'IN'
  is_default?: boolean
}>

export type AddressUpdatePayload = Readonly<{
  recipient_name?: string
  mobile?: string
  house_number?: string
  street?: string
  locality?: string
  landmark?: string | null
  city?: string
  state?: string
  pin_code?: string
  country_code?: 'IN'
}>

export type AccountErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'address_limit'
  | 'validation'
  | 'rate_limited'
  | 'unavailable'
  | 'network'
  | 'aborted'
  | 'invalid_response'

export type AccountFailure = Readonly<{
  ok: false
  status: number
  code: AccountErrorCode
  retryAfterSeconds?: number
  message: string
}>

export type AccountResult<T> =
  | Readonly<{ ok: true; data: T }>
  | AccountFailure

export type AccountApiClient = Readonly<{
  getProfile: (signal?: AbortSignal) => Promise<AccountResult<CustomerProfile>>
  updateProfile: (payload: ProfileUpdatePayload, signal?: AbortSignal) => Promise<AccountResult<CustomerProfile>>
  listAddresses: (signal?: AbortSignal) => Promise<AccountResult<readonly SavedAddress[]>>
  createAddress: (payload: AddressCreatePayload, signal?: AbortSignal) => Promise<AccountResult<SavedAddress>>
  updateAddress: (id: string, payload: AddressUpdatePayload, signal?: AbortSignal) => Promise<AccountResult<SavedAddress>>
  deleteAddress: (id: string, signal?: AbortSignal) => Promise<AccountResult<void>>
  setDefaultAddress: (id: string, signal?: AbortSignal) => Promise<AccountResult<SavedAddress>>
}>

const canonicalIndianMobile = /^\+91[6-9][0-9]{9}$/
const validPinCode = /^[1-9][0-9]{5}$/

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isValidIsoTimestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

export function parseCustomerProfile(payload: unknown): CustomerProfile | null {
  if (!isPlainRecord(payload)) return null
  const {
    id,
    first_name: firstName,
    last_name: lastName,
    email,
    masked_phone: maskedPhone,
    email_verified: emailVerified,
    phone_verified: phoneVerified,
    has_password: hasPassword,
  } = payload

  if (!isUuid(id)) return null
  if (firstName !== null && typeof firstName !== 'string') return null
  if (lastName !== null && typeof lastName !== 'string') return null
  if (email !== null && (typeof email !== 'string' || !email.includes('@'))) return null
  if (maskedPhone !== null && !isValidMaskedPhone(maskedPhone)) return null
  if (email === null && maskedPhone === null) return null
  if (typeof emailVerified !== 'boolean') return null
  if (typeof phoneVerified !== 'boolean') return null
  if (typeof hasPassword !== 'boolean') return null

  return {
    id,
    firstName: cleanOptionalName(firstName),
    lastName: cleanOptionalName(lastName),
    email: email === null ? null : email,
    maskedPhone: maskedPhone === null ? null : maskedPhone.trim(),
    emailVerified,
    phoneVerified,
    hasPassword,
  }
}

export function parseSavedAddress(payload: unknown): SavedAddress | null {
  if (!isPlainRecord(payload)) return null
  const {
    id,
    recipient_name: recipientName,
    mobile,
    masked_mobile: maskedMobile,
    house_number: houseNumber,
    street,
    locality,
    landmark,
    city,
    state,
    pin_code: pinCode,
    country_code: countryCode,
    is_default: isDefault,
    created_at: createdAt,
    updated_at: updatedAt,
  } = payload

  if (!isUuid(id)) return null
  if (!isNonEmptyString(recipientName)) return null
  if (typeof mobile !== 'string' || !canonicalIndianMobile.test(mobile)) return null
  if (!isValidMaskedPhone(maskedMobile)) return null
  if (!isNonEmptyString(houseNumber)) return null
  if (!isNonEmptyString(street)) return null
  if (!isNonEmptyString(locality)) return null
  if (landmark !== null && typeof landmark !== 'string') return null
  if (!isNonEmptyString(city)) return null
  if (typeof state !== 'string' || !INDIAN_STATES.includes(state)) return null
  if (typeof pinCode !== 'string' || !validPinCode.test(pinCode)) return null
  if (countryCode !== 'IN') return null
  if (typeof isDefault !== 'boolean') return null
  if (!isValidIsoTimestamp(createdAt) || !isValidIsoTimestamp(updatedAt)) return null

  const cleanLandmark = typeof landmark === 'string' ? normalizeAccountText(landmark) : ''

  return {
    id,
    recipientName,
    mobile,
    maskedMobile: maskedMobile.trim(),
    houseNumber,
    street,
    locality,
    ...(cleanLandmark ? { landmark: cleanLandmark } : {}),
    city,
    state,
    pinCode,
    country: 'India',
    isDefault,
    createdAt,
    updatedAt,
  }
}

export function parseAddressList(payload: unknown): readonly SavedAddress[] | null {
  if (!isPlainRecord(payload) || !Array.isArray(payload.addresses)) return null
  const parsed: SavedAddress[] = []
  for (const item of payload.addresses) {
    const address = parseSavedAddress(item)
    if (!address) return null
    parsed.push(address)
  }
  return parsed
}

export function accountCustomerFromProfile(profile: CustomerProfile): AccountCustomer {
  return {
    id: profile.id,
    firstName: profile.firstName,
    lastName: profile.lastName,
    email: profile.email,
    emailVerification: profile.email === null
      ? 'unknown'
      : profile.emailVerified
        ? 'verified'
        : 'unverified',
    maskedPhone: profile.maskedPhone,
    phoneVerification: profile.maskedPhone === null
      ? 'unknown'
      : profile.phoneVerified
        ? 'verified'
        : 'unverified',
    hasPassword: profile.hasPassword,
  }
}

export function normalizeNullableName(raw: string): string | null {
  const clean = normalizeAccountText(raw)
  return clean.length > 0 ? clean : null
}

export function buildProfilePatch(
  current: Pick<CustomerProfile, 'firstName' | 'lastName'>,
  draft: ProfileDraft,
): ProfileUpdatePayload | null {
  const nextFirst = normalizeNullableName(draft.firstName)
  const nextLast = normalizeNullableName(draft.lastName)
  const currentFirst = current.firstName ?? null
  const currentLast = current.lastName ?? null
  const patch: { first_name?: string | null; last_name?: string | null } = {}
  if (nextFirst !== currentFirst) patch.first_name = nextFirst
  if (nextLast !== currentLast) patch.last_name = nextLast
  return Object.keys(patch).length > 0 ? patch : null
}

function canonicalMobileOrRaw(raw: string): string {
  const checked = validateMobileIdentity(raw)
  return checked.ok ? checked.identity : normalizeAccountText(raw)
}

export function buildAddressCreatePayload(draft: AddressDraft, isFirst: boolean): AddressCreatePayload {
  const cleanLandmark = normalizeAccountText(draft.landmark)
  return {
    recipient_name: normalizeAccountText(draft.recipientName),
    mobile: canonicalMobileOrRaw(draft.mobile),
    house_number: normalizeAccountText(draft.houseNumber),
    street: normalizeAccountText(draft.street),
    locality: normalizeAccountText(draft.locality),
    landmark: cleanLandmark.length > 0 ? cleanLandmark : null,
    city: normalizeAccountText(draft.city),
    state: normalizeAccountText(draft.state),
    pin_code: normalizeAccountText(draft.pinCode),
    country_code: 'IN',
    is_default: isFirst ? true : draft.isDefault,
  }
}

export function buildAddressPatchPayload(original: SavedAddress, draft: AddressDraft): AddressUpdatePayload | null {
  const patch: {
    recipient_name?: string
    mobile?: string
    house_number?: string
    street?: string
    locality?: string
    landmark?: string | null
    city?: string
    state?: string
    pin_code?: string
    country_code?: 'IN'
  } = {}

  const recipient = normalizeAccountText(draft.recipientName)
  if (recipient !== original.recipientName) patch.recipient_name = recipient

  const mobile = canonicalMobileOrRaw(draft.mobile)
  const originalMobile = canonicalMobileOrRaw(original.mobile)
  if (mobile !== originalMobile) patch.mobile = mobile

  const house = normalizeAccountText(draft.houseNumber)
  if (house !== original.houseNumber) patch.house_number = house

  const street = normalizeAccountText(draft.street)
  if (street !== original.street) patch.street = street

  const locality = normalizeAccountText(draft.locality)
  if (locality !== original.locality) patch.locality = locality

  const landmark = normalizeAccountText(draft.landmark)
  const nextLandmark = landmark.length > 0 ? landmark : null
  const origLandmark = original.landmark ? normalizeAccountText(original.landmark) : null
  if (nextLandmark !== origLandmark) patch.landmark = nextLandmark

  const city = normalizeAccountText(draft.city)
  if (city !== original.city) patch.city = city

  const state = normalizeAccountText(draft.state)
  if (state !== original.state) patch.state = state

  const pinCode = normalizeAccountText(draft.pinCode)
  if (pinCode !== original.pinCode) patch.pin_code = pinCode

  return Object.keys(patch).length > 0 ? patch : null
}

type RequestContext = 'profile-read' | 'profile-write' | 'address-read' | 'address-write'

function mapFailure(response: Response, context: RequestContext): AccountFailure {
  const { status } = response
  if (status === 401) {
    return {
      ok: false,
      status,
      code: 'unauthorized',
      message: 'Your session ended. Sign in again to continue.',
    }
  }
  if (status === 403) {
    return {
      ok: false,
      status,
      code: 'forbidden',
      message: 'This request couldn’t be verified. Reload the page and try again.',
    }
  }
  if (status === 404) {
    return {
      ok: false,
      status,
      code: 'not_found',
      message: 'That saved address is no longer available. Your list has been refreshed.',
    }
  }
  if (status === 409) {
    return {
      ok: false,
      status,
      code: 'address_limit',
      message: `You can save up to ${MAX_SAVED_ADDRESSES} delivery addresses. Remove one before adding another.`,
    }
  }
  if (status === 429) {
    const retryAfterSeconds = parseRetryAfterSeconds(response.headers.get('Retry-After'))
    return {
      ok: false,
      status,
      code: 'rate_limited',
      retryAfterSeconds,
      message: retryAfterSeconds
        ? `Too many updates. Try again in ${formatCountdown(retryAfterSeconds)}.`
        : 'Too many updates right now. Please wait a moment and try again.',
    }
  }
  if (status === 411 || status === 413 || status === 415 || status === 422) {
    return {
      ok: false,
      status,
      code: 'validation',
      message: context === 'profile-write'
        ? 'Check your name details and try again.'
        : 'Check the address details and try again.',
    }
  }
  if (status >= 500) {
    return {
      ok: false,
      status,
      code: 'unavailable',
      message: context === 'address-read' || context === 'address-write'
        ? 'Saved addresses are temporarily unavailable. Please try again shortly.'
        : 'Your personal details are temporarily unavailable. Please try again shortly.',
    }
  }
  return {
    ok: false,
    status,
    code: 'invalid_response',
    message: 'We couldn’t complete your request right now. Please try again.',
  }
}

function invalidResponseFailure(): AccountFailure {
  return {
    ok: false,
    status: 0,
    code: 'invalid_response',
    message: 'We received an unexpected response. Please try again.',
  }
}

function addressEndpoint(id: string, suffix = ''): string | null {
  if (!isUuid(id)) return null
  return `/api/v1/account/addresses/${encodeURIComponent(id)}${suffix}`
}

async function sendAccountRequest<T>(
  fetcher: typeof fetch,
  path: string,
  options: {
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE'
    context: RequestContext
    body?: unknown
    expectStatus: number | readonly number[]
    parse: (json: unknown) => T | null
    signal?: AbortSignal
  },
): Promise<AccountResult<T>> {
  const merged = mergeSignal(options.signal, ACCOUNT_REQUEST_TIMEOUT_MS)
  const isMutation = options.method !== 'GET'
  const hasJsonBody = options.body !== undefined
  try {
    const response = await requestApi(fetcher, path, {
      method: options.method,
      credentials: 'include',
      redirect: 'error',
      cache: 'no-store',
      signal: merged.signal,
      headers: {
        Accept: 'application/json, application/problem+json',
        ...(isMutation ? { 'X-MallVerse-CSRF': '1' } : {}),
        ...(hasJsonBody ? { 'Content-Type': 'application/json' } : {}),
      },
      body: hasJsonBody ? JSON.stringify(options.body) : undefined,
    })

    const expected = Array.isArray(options.expectStatus) ? options.expectStatus : [options.expectStatus]
    if (!expected.includes(response.status)) {
      return mapFailure(response, options.context)
    }
    if (response.status === 204) {
      return { ok: true, data: options.parse(undefined) as T }
    }
    let json: unknown
    try {
      json = await response.json()
    } catch {
      return invalidResponseFailure()
    }
    const parsed = options.parse(json)
    if (parsed === null) return invalidResponseFailure()
    return { ok: true, data: parsed }
  } catch {
    if (options.signal?.aborted) {
      return { ok: false, status: 0, code: 'aborted', message: '' }
    }
    if (merged.signal.aborted) {
      return {
        ok: false,
        status: 0,
        code: 'network',
        message: 'The request took too long. Check your connection and try again.',
      }
    }
    return {
      ok: false,
      status: 0,
      code: 'network',
      message: 'We couldn’t reach your account right now. Check your connection and try again.',
    }
  } finally {
    merged.cleanup()
  }
}

export function createAccountClient(fetcher: typeof fetch): AccountApiClient {
  return {
    getProfile(signal) {
      return sendAccountRequest(fetcher, '/api/v1/account/profile', {
        method: 'GET',
        context: 'profile-read',
        expectStatus: 200,
        parse: parseCustomerProfile,
        signal,
      })
    },

    updateProfile(payload, signal) {
      return sendAccountRequest(fetcher, '/api/v1/account/profile', {
        method: 'PATCH',
        context: 'profile-write',
        body: payload,
        expectStatus: 200,
        parse: parseCustomerProfile,
        signal,
      })
    },

    listAddresses(signal) {
      return sendAccountRequest(fetcher, '/api/v1/account/addresses', {
        method: 'GET',
        context: 'address-read',
        expectStatus: 200,
        parse: parseAddressList,
        signal,
      })
    },

    createAddress(payload, signal) {
      return sendAccountRequest(fetcher, '/api/v1/account/addresses', {
        method: 'POST',
        context: 'address-write',
        body: payload,
        expectStatus: 201,
        parse: parseSavedAddress,
        signal,
      })
    },

    updateAddress(id, payload, signal) {
      const path = addressEndpoint(id)
      if (!path) {
        return Promise.resolve({
          ok: false,
          status: 404,
          code: 'not_found',
          message: 'That saved address is no longer available. Your list has been refreshed.',
        })
      }
      return sendAccountRequest(fetcher, path, {
        method: 'PATCH',
        context: 'address-write',
        body: payload,
        expectStatus: 200,
        parse: parseSavedAddress,
        signal,
      })
    },

    deleteAddress(id, signal) {
      const path = addressEndpoint(id)
      if (!path) {
        return Promise.resolve({
          ok: false,
          status: 404,
          code: 'not_found',
          message: 'That saved address is no longer available. Your list has been refreshed.',
        })
      }
      return sendAccountRequest(fetcher, path, {
        method: 'DELETE',
        context: 'address-write',
        expectStatus: 204,
        parse: () => undefined,
        signal,
      })
    },

    setDefaultAddress(id, signal) {
      const path = addressEndpoint(id, '/default')
      if (!path) {
        return Promise.resolve({
          ok: false,
          status: 404,
          code: 'not_found',
          message: 'That saved address is no longer available. Your list has been refreshed.',
        })
      }
      return sendAccountRequest(fetcher, path, {
        method: 'PATCH',
        context: 'address-write',
        expectStatus: 200,
        parse: parseSavedAddress,
        signal,
      })
    },
  }
}
