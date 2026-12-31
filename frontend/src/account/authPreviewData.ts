import type { AuthChannel, AuthMode, OtpChallenge } from './otp'
import { maskDestination } from './otp'
import type { Identity } from './session'

// Strictly synthetic preview data for visual review only.
// Never imported by production code or connected to real customer sessions.
export const PREVIEW_MODE = 'auth-preview'
export const PREVIEW_EMAIL = 'ananya.sharma@mallverse.invalid'
export const PREVIEW_MOBILE_NATIONAL = '9000012345'
export const PREVIEW_MOBILE_E164 = '+919000012345'
export const PREVIEW_CHALLENGE_ID = '00000000-0000-4000-8000-000000000001'

export const PREVIEW_PHONE_ONLY_CUSTOMER: Identity = {
  id: '00000000-0000-4000-8000-000000000099',
  email: null,
  maskedPhone: maskDestination('mobile', PREVIEW_MOBILE_E164),
}

export type PreviewScenarioId =
  | 'email-entry'
  | 'mobile-entry'
  | 'email-password'
  | 'email-register'
  | 'otp-requested'
  | 'otp-mobile-verify'
  | 'otp-pending'
  | 'otp-invalid'
  | 'otp-expired'
  | 'otp-exhausted'
  | 'otp-cooldown'
  | 'otp-rate-limited'
  | 'otp-unavailable'
  | 'otp-success'
  | 'phone-only-account'

export type PreviewScenario = Readonly<{
  id: PreviewScenarioId
  label: string
  channel: AuthChannel
  mode: AuthMode
  register?: boolean
  otpCode?: string
  expiresRemaining?: number
  resendRemaining?: number
  expired?: boolean
  exhausted?: boolean
  busy?: boolean
  busyLabel?: string
  error?: string
  notice?: string
  noticeTone?: 'info' | 'warning' | 'success'
  otpSuccess?: boolean
  customer?: Identity | null
}>

export const PREVIEW_SCENARIOS: readonly PreviewScenario[] = [
  { id: 'email-entry', label: 'Email OTP', channel: 'email', mode: 'otp-entry' },
  { id: 'mobile-entry', label: 'Mobile +91', channel: 'mobile', mode: 'otp-entry' },
  { id: 'email-password', label: 'Password', channel: 'email', mode: 'password' },
  { id: 'email-register', label: 'Register', channel: 'email', mode: 'password', register: true },
  {
    id: 'otp-requested',
    label: 'OTP Verify',
    channel: 'email',
    mode: 'otp-verify',
    otpCode: '48',
    expiresRemaining: 288,
    resendRemaining: 24,
  },
  {
    id: 'otp-mobile-verify',
    label: 'Mobile OTP Verify',
    channel: 'mobile',
    mode: 'otp-verify',
    otpCode: '1234',
    expiresRemaining: 274,
    resendRemaining: 19,
  },
  {
    id: 'otp-pending',
    label: 'Verifying',
    channel: 'email',
    mode: 'otp-verify',
    otpCode: '482910',
    expiresRemaining: 262,
    resendRemaining: 0,
    busy: true,
    busyLabel: 'Verifying…',
  },
  {
    id: 'otp-invalid',
    label: 'Invalid OTP',
    channel: 'email',
    mode: 'otp-verify',
    otpCode: '904218',
    expiresRemaining: 245,
    resendRemaining: 0,
    error: 'That code isn’t valid or has expired. Request a new code or sign in with your password if you previously created one.',
  },
  {
    id: 'otp-expired',
    label: 'Expired',
    channel: 'email',
    mode: 'otp-verify',
    otpCode: '482910',
    expiresRemaining: 0,
    resendRemaining: 0,
    expired: true,
    error: 'This code has expired. Request a new code to continue.',
  },
  {
    id: 'otp-exhausted',
    label: 'Exhausted',
    channel: 'email',
    mode: 'otp-verify',
    otpCode: '111222',
    expiresRemaining: 188,
    resendRemaining: 0,
    exhausted: true,
    error: 'Too many incorrect attempts for this code. Request a new code to try again.',
  },
  {
    id: 'otp-cooldown',
    label: 'Cooldown',
    channel: 'email',
    mode: 'otp-verify',
    otpCode: '',
    expiresRemaining: 291,
    resendRemaining: 27,
    notice: 'A fresh verification code was requested (simulated preview).',
    noticeTone: 'info',
  },
  {
    id: 'otp-rate-limited',
    label: 'Rate limited',
    channel: 'email',
    mode: 'otp-entry',
    error: 'Too many code requests. Try again in 0:45.',
  },
  {
    id: 'otp-unavailable',
    label: 'Unavailable',
    channel: 'mobile',
    mode: 'otp-entry',
    notice: 'One-time code sign-in is not available right now. Please try again later.',
    noticeTone: 'warning',
  },
  {
    id: 'otp-success',
    label: 'Verified',
    channel: 'email',
    mode: 'otp-verify',
    otpSuccess: true,
    notice: 'Preview only — no real session or cookie was created.',
    noticeTone: 'success',
  },
  {
    id: 'phone-only-account',
    label: 'Mobile Account',
    channel: 'mobile',
    mode: 'otp-entry',
    customer: PREVIEW_PHONE_ONLY_CUSTOMER,
  },
] as const

export function makePreviewChallenge(channel: AuthChannel): OtpChallenge {
  const identity = channel === 'email' ? PREVIEW_EMAIL : PREVIEW_MOBILE_E164
  return {
    channel,
    identity,
    maskedDestination: maskDestination(channel, identity),
    challengeId: PREVIEW_CHALLENGE_ID,
    expiresInSeconds: 300,
    resendAfterSeconds: 30,
  }
}

export function resolveInitialScenario(search: string): PreviewScenarioId {
  const requested = new URLSearchParams(search).get('state')
  const match = PREVIEW_SCENARIOS.find(item => item.id === requested)
  return match?.id ?? 'email-entry'
}
