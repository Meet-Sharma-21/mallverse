import { requestApi } from '../api/transport.ts'

export type AuthChannel = 'email' | 'mobile'
export type AuthMode = 'otp-entry' | 'password' | 'otp-verify'
export type CountryCode = 'IN'

export type CountryRule = Readonly<{
  code: CountryCode
  label: string
  dialCode: '+91'
  nationalDigits: 10
  placeholder: string
  pattern: RegExp
}>

// Data-driven allowlist for future expansion; only India (+91) is active.
export const SUPPORTED_COUNTRIES: readonly CountryRule[] = [
  {
    code: 'IN',
    label: 'India',
    dialCode: '+91',
    nationalDigits: 10,
    placeholder: '98765 43210',
    pattern: /^[6-9]\d{9}$/,
  },
] as const

export const DEFAULT_COUNTRY: CountryRule = SUPPORTED_COUNTRIES[0]
export const OTP_LENGTH = 6
export const DEFAULT_OTP_EXPIRY_SECONDS = 300
export const DEFAULT_RESEND_AFTER_SECONDS = 30
export const OTP_UNAVAILABLE_MESSAGE =
  'One-time code sign-in is not available right now. Please try again later.'
export const EMAIL_OTP_UNAVAILABLE_MESSAGE =
  'One-time code sign-in is not available yet. Continue with your password below.'
export const MOBILE_OTP_UNAVAILABLE_MESSAGE =
  'Mobile one-time code sign-in is not available yet. Please sign in with email and password.'

export type OtpCustomer = Readonly<{
  id: string
  email: string | null
  maskedPhone: string | null
}>

export type OtpChallenge = Readonly<{
  channel: AuthChannel
  identity: string
  maskedDestination: string
  challengeId: string
  expiresInSeconds: number
  resendAfterSeconds: number
}>

export type OtpRequestResult =
  | Readonly<{ ok: true; challenge: OtpChallenge }>
  | Readonly<{ ok: false; status: number; code?: string; retryAfterSeconds?: number; message: string }>

export type OtpVerifyResult =
  | Readonly<{ ok: true; customer: OtpCustomer }>
  | Readonly<{ ok: false; status: number; code?: string; retryAfterSeconds?: number; message: string }>

export function normalizeEmailIdentity(raw: string): string {
  return raw.trim().toLowerCase()
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

export function validateEmailIdentity(raw: string): Readonly<{ ok: true; identity: string } | { ok: false; message: string }> {
  const identity = normalizeEmailIdentity(raw)
  if (!identity) return { ok: false, message: 'Enter your email address.' }
  if (identity.length > 320 || /\s/.test(identity) || hasControlChars(identity)) {
    return { ok: false, message: 'Enter a valid email address.' }
  }
  const at = identity.indexOf('@')
  if (at <= 0 || at !== identity.lastIndexOf('@') || at === identity.length - 1) {
    return { ok: false, message: 'Enter a valid email address.' }
  }
  const domain = identity.slice(at + 1)
  if (!domain.includes('.') || domain.startsWith('.') || domain.endsWith('.') || domain.includes('..')) {
    return { ok: false, message: 'Enter a valid email address.' }
  }
  return { ok: true, identity }
}

export function extractAsciiDigits(raw: string, maxLength?: number): string {
  let digits = ''
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i)
    if (code >= 48 && code <= 57) {
      digits += raw[i]
      if (maxLength !== undefined && digits.length >= maxLength) break
    }
  }
  return digits
}

export function formatNationalMobileDisplay(raw: string, country: CountryRule = DEFAULT_COUNTRY): string {
  const digits = extractAsciiDigits(raw, country.nationalDigits)
  if (country.code === 'IN' && digits.length > 5) {
    return `${digits.slice(0, 5)} ${digits.slice(5)}`
  }
  return digits
}

export function validateMobileIdentity(
  raw: string,
  country: CountryRule = DEFAULT_COUNTRY,
): Readonly<{ ok: true; identity: string; nationalDigits: string } | { ok: false; message: string }> {
  const trimmed = raw.trim()
  if (!trimmed) return { ok: false, message: 'Enter your mobile number.' }
  // Reject non-ASCII digits explicitly rather than silently discarding them.
  if (/[^\d\s()+-]/.test(trimmed)) {
    return { ok: false, message: 'Enter a valid 10-digit Indian mobile number.' }
  }
  let digits = extractAsciiDigits(trimmed)
  if (trimmed.startsWith(country.dialCode) && digits.length === country.nationalDigits + 2) {
    digits = digits.slice(2)
  } else if (digits.startsWith('91') && digits.length === country.nationalDigits + 2) {
    digits = digits.slice(2)
  }
  if (digits.length !== country.nationalDigits || !country.pattern.test(digits)) {
    return { ok: false, message: 'Enter a valid 10-digit Indian mobile number.' }
  }
  return { ok: true, identity: `${country.dialCode}${digits}`, nationalDigits: digits }
}

export function normalizeOtpInput(raw: string): string {
  return extractAsciiDigits(raw, OTP_LENGTH)
}

export function isValidOtpCode(value: string): boolean {
  return /^\d{6}$/.test(value)
}

export function validateOtpCode(value: string): Readonly<{ ok: true; code: string } | { ok: false; message: string }> {
  if (!value) return { ok: false, message: 'Enter the 6-digit verification code.' }
  if (!isValidOtpCode(value)) return { ok: false, message: 'Enter all 6 digits using numbers 0–9.' }
  return { ok: true, code: value }
}

export function maskEmail(email: string): string {
  const normalized = normalizeEmailIdentity(email)
  const at = normalized.indexOf('@')
  if (at <= 0) return 'your email'
  const local = normalized.slice(0, at)
  const domain = normalized.slice(at + 1)
  const visible = local.length <= 2 ? local[0] : local.slice(0, 2)
  return `${visible}•••@${domain}`
}

export function maskPhone(e164: string, country: CountryRule = DEFAULT_COUNTRY): string {
  const digits = extractAsciiDigits(e164)
  if (e164.startsWith(country.dialCode) && digits.length === country.nationalDigits + 2) {
    const tail = digits.slice(-3)
    return `${country.dialCode} ••••• ••${tail}`
  }
  if (digits.length >= 4) {
    return `+••• ••${digits.slice(-3)}`
  }
  return 'your mobile number'
}

export function isValidMaskedPhone(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 32) return false
  if (hasControlChars(trimmed)) return false
  return /[•*xX]/.test(trimmed) && /\d/.test(trimmed)
}

export function maskDestination(channel: AuthChannel, identity: string): string {
  return channel === 'email' ? maskEmail(identity) : maskPhone(identity)
}

export function formatCountdown(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds))
  const minutes = Math.floor(clamped / 60)
  const seconds = clamped % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

export function parseRetryAfterSeconds(header: string | null): number | undefined {
  if (!header) return undefined
  const trimmed = header.trim()
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed)
    return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : undefined
  }
  const dateMs = Date.parse(trimmed)
  if (Number.isFinite(dateMs)) {
    const delta = Math.ceil((dateMs - Date.now()) / 1000)
    return delta > 0 ? delta : undefined
  }
  return undefined
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
}

function positiveInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : fallback
}

function mapOtpRequestError(status: number, retryAfterSeconds?: number): string {
  if (status === 429) {
    return retryAfterSeconds
      ? `Too many code requests. Try again in ${formatCountdown(retryAfterSeconds)}.`
      : 'Too many code requests. Please wait a moment and try again.'
  }
  if (status === 503) return OTP_UNAVAILABLE_MESSAGE
  if (status === 422) return 'Check the details you entered and try again.'
  if (status === 403) return 'This request couldn’t be verified. Reload the page and try again.'
  return 'We couldn’t send a verification code right now. Check your connection and try again.'
}

function mapOtpVerifyError(status: number, retryAfterSeconds?: number): string {
  if (status === 401) {
    return 'That code isn’t valid or has expired. Request a new code or sign in with your password if you previously created one.'
  }
  if (status === 429) {
    return retryAfterSeconds
      ? `Too many verification attempts. Try again in ${formatCountdown(retryAfterSeconds)}.`
      : 'Too many verification attempts. Please wait a moment and try again.'
  }
  if (status === 503) return OTP_UNAVAILABLE_MESSAGE
  if (status === 422) return 'Enter all 6 digits of your verification code.'
  if (status === 403) return 'This request couldn’t be verified. Reload the page and try again.'
  return 'We couldn’t verify your code right now. Check your connection and try again.'
}

export type OtpRequestPayload = Readonly<{
  channel: AuthChannel
  identity: string
  challengeId?: string
  signal?: AbortSignal
}>

export type OtpVerifyPayload = Readonly<{
  channel: AuthChannel
  identity: string
  challengeId: string
  code: string
  signal?: AbortSignal
}>

export type OtpService = Readonly<{
  requestCode: (payload: OtpRequestPayload) => Promise<OtpRequestResult>
  verifyCode: (payload: OtpVerifyPayload) => Promise<OtpVerifyResult>
}>

function mergeSignal(external?: AbortSignal, timeoutMs = 10000) {
  const controller = new AbortController()
  const onAbort = () => controller.abort(external?.reason)
  if (external?.aborted) controller.abort(external.reason)
  else external?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  return {
    signal: controller.signal,
    cleanup() {
      clearTimeout(timer)
      external?.removeEventListener('abort', onAbort)
    },
  }
}

// Planned service boundary matching docs/otp-foundation.md.
// Not activated in the live Account component until backend OTP endpoints exist.
export function createOtpClient(fetcher: typeof fetch): OtpService {
  return {
    async requestCode(payload): Promise<OtpRequestResult> {
      const merged = mergeSignal(payload.signal)
      try {
        const body: Record<string, string> = {
          channel: payload.channel,
          identity: payload.identity,
        }
        if (payload.challengeId) body.challenge_id = payload.challengeId
        const response = await requestApi(fetcher, '/api/v1/auth/otp/request', {
          method: 'POST',
          credentials: 'include',
          redirect: 'error',
          cache: 'no-store',
          signal: merged.signal,
          headers: {
            Accept: 'application/json, application/problem+json',
            'Content-Type': 'application/json',
            'X-MallVerse-CSRF': '1',
          },
          body: JSON.stringify(body),
        })
        const { status } = response
        if (status === 429) {
          const retryAfterSeconds = parseRetryAfterSeconds(response.headers.get('Retry-After'))
          return { ok: false, status, code: 'rate_limited', retryAfterSeconds, message: mapOtpRequestError(status, retryAfterSeconds) }
        }
        if (status !== 202) {
          return { ok: false, status, message: mapOtpRequestError(status) }
        }
        const json = await response.json()
        if (!isUuid(json?.challenge_id)) {
          return { ok: false, status: 0, message: mapOtpRequestError(0) }
        }
        return {
          ok: true,
          challenge: {
            channel: payload.channel,
            identity: payload.identity,
            maskedDestination: maskDestination(payload.channel, payload.identity),
            challengeId: json.challenge_id,
            expiresInSeconds: positiveInt(json.expires_in_seconds, DEFAULT_OTP_EXPIRY_SECONDS),
            resendAfterSeconds: positiveInt(json.resend_after_seconds, DEFAULT_RESEND_AFTER_SECONDS),
          },
        }
      } catch {
        return { ok: false, status: 0, message: mapOtpRequestError(0) }
      } finally {
        merged.cleanup()
      }
    },

    async verifyCode(payload): Promise<OtpVerifyResult> {
      const merged = mergeSignal(payload.signal)
      try {
        const response = await requestApi(fetcher, '/api/v1/auth/otp/verify', {
          method: 'POST',
          credentials: 'include',
          redirect: 'error',
          cache: 'no-store',
          signal: merged.signal,
          headers: {
            Accept: 'application/json, application/problem+json',
            'Content-Type': 'application/json',
            'X-MallVerse-CSRF': '1',
          },
          body: JSON.stringify({
            channel: payload.channel,
            identity: payload.identity,
            challenge_id: payload.challengeId,
            code: payload.code,
          }),
        })
        const { status } = response
        if (status === 429) {
          const retryAfterSeconds = parseRetryAfterSeconds(response.headers.get('Retry-After'))
          return { ok: false, status, code: 'rate_limited', retryAfterSeconds, message: mapOtpVerifyError(status, retryAfterSeconds) }
        }
        if (status !== 200) {
          return { ok: false, status, message: mapOtpVerifyError(status) }
        }
        const json = await response.json()
        const id = json?.id
        const email = json?.email === undefined ? null : json.email
        const rawMaskedPhone = json?.masked_phone === undefined ? null : json.masked_phone
        const validEmail = email === null || (typeof email === 'string' && email.includes('@'))
        const validPhone = rawMaskedPhone === null || isValidMaskedPhone(rawMaskedPhone)
        if (typeof id !== 'string' || !id || !validEmail || !validPhone || (email === null && rawMaskedPhone === null)) {
          return { ok: false, status: 0, message: mapOtpVerifyError(0) }
        }
        return {
          ok: true,
          customer: {
            id,
            email,
            maskedPhone: rawMaskedPhone,
          },
        }
      } catch {
        return { ok: false, status: 0, message: mapOtpVerifyError(0) }
      } finally {
        merged.cleanup()
      }
    },
  }
}
