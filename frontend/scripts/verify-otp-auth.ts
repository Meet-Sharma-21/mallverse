import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import {
  createOtpClient,
  DEFAULT_COUNTRY,
  formatCountdown,
  formatNationalMobileDisplay,
  isValidMaskedPhone,
  isValidOtpCode,
  maskDestination,
  maskEmail,
  maskPhone,
  normalizeEmailIdentity,
  normalizeOtpInput,
  parseRetryAfterSeconds,
  SUPPORTED_COUNTRIES,
  validateEmailIdentity,
  validateMobileIdentity,
  validateOtpCode,
} from '../src/account/otp.ts'
import { createSession } from '../src/account/session.ts'

const frontendRoot = resolve(import.meta.dirname, '..')
const readSrc = (rel: string) => readFileSync(resolve(frontendRoot, rel), 'utf8')

test('country allowlist supports only India (+91) initially', () => {
  assert.equal(SUPPORTED_COUNTRIES.length, 1)
  assert.equal(DEFAULT_COUNTRY.code, 'IN')
  assert.equal(DEFAULT_COUNTRY.dialCode, '+91')
  assert.equal(DEFAULT_COUNTRY.nationalDigits, 10)
})

test('email identity normalization and validation', () => {
  assert.equal(normalizeEmailIdentity('  Ananya.Sharma@Example.INVALID  '), 'ananya.sharma@example.invalid')
  assert.deepEqual(validateEmailIdentity('  User@Example.INVALID '), { ok: true, identity: 'user@example.invalid' })
  for (const invalid of ['', '   ', 'no-at', 'a@b', 'a@b.', 'a@.b', 'a@b..c', 'a b@c.com', 'a@b@c.com']) {
    assert.equal(validateEmailIdentity(invalid).ok, false, `Expected invalid email: ${JSON.stringify(invalid)}`)
  }
})

test('mobile identity validation enforces India +91 canonical E.164', () => {
  assert.deepEqual(validateMobileIdentity('9876543210'), {
    ok: true,
    identity: '+919876543210',
    nationalDigits: '9876543210',
  })
  assert.deepEqual(validateMobileIdentity('98765 43210'), {
    ok: true,
    identity: '+919876543210',
    nationalDigits: '9876543210',
  })
  assert.deepEqual(validateMobileIdentity('+91 98765 43210'), {
    ok: true,
    identity: '+919876543210',
    nationalDigits: '9876543210',
  })
  assert.equal(formatNationalMobileDisplay('9876543210'), '98765 43210')
  assert.equal(formatNationalMobileDisplay('9876'), '9876')
  for (const invalid of ['', '1234567890', '5876543210', '987654321', '+14155551234', '٩٨٧٦٥٤٣٢١٠', '98765abcde']) {
    assert.equal(validateMobileIdentity(invalid).ok, false, `Expected invalid mobile: ${JSON.stringify(invalid)}`)
  }
})

test('OTP code normalization handles paste, leading zeros, and ASCII digits only', () => {
  assert.equal(normalizeOtpInput('004 291'), '004291')
  assert.equal(normalizeOtpInput('01-23-45-99'), '012345')
  assert.equal(normalizeOtpInput('abc 019 x 284'), '019284')
  assert.equal(normalizeOtpInput('٠١٢٣٤٥'), '')
  assert.equal(isValidOtpCode('004291'), true)
  assert.equal(isValidOtpCode('00429'), false)
  assert.equal(isValidOtpCode('00429a'), false)
  assert.deepEqual(validateOtpCode('004291'), { ok: true, code: '004291' })
  assert.equal(validateOtpCode('').ok, false)
  assert.equal(validateOtpCode('123').ok, false)
})

test('destination masking and masked phone validation', () => {
  assert.equal(maskEmail('ananya@mallverse.invalid'), 'an•••@mallverse.invalid')
  assert.equal(maskEmail('a@mallverse.invalid'), 'a•••@mallverse.invalid')
  assert.equal(maskPhone('+919000012345'), '+91 ••••• ••345')
  assert.equal(maskDestination('email', 'ananya@mallverse.invalid'), 'an•••@mallverse.invalid')
  assert.equal(maskDestination('mobile', '+919000012345'), '+91 ••••• ••345')
  assert.equal(isValidMaskedPhone('+91 ••••• ••345'), true)
  assert.equal(isValidMaskedPhone('+91******345'), true)
  assert.equal(isValidMaskedPhone('+919000012345'), false)
  assert.equal(isValidMaskedPhone(''), false)
  assert.equal(isValidMaskedPhone('phone\u0000***1'), false)
})

test('countdown formatting and Retry-After parsing', () => {
  assert.equal(formatCountdown(300), '5:00')
  assert.equal(formatCountdown(28), '0:28')
  assert.equal(formatCountdown(0), '0:00')
  assert.equal(formatCountdown(-5), '0:00')
  assert.equal(parseRetryAfterSeconds('45'), 45)
  assert.equal(parseRetryAfterSeconds('0'), undefined)
  assert.equal(parseRetryAfterSeconds('invalid'), undefined)
  assert.equal(parseRetryAfterSeconds(null), undefined)
  const futureDate = new Date(Date.now() + 15000).toUTCString()
  const parsedDate = parseRetryAfterSeconds(futureDate)
  assert.ok(parsedDate !== undefined && parsedDate > 0 && parsedDate <= 20)
})

test('OTP client matches docs/otp-foundation.md contract', async () => {
  const challengeId = '11111111-2222-4333-8444-555555555555'
  const calls: [string, RequestInit][] = []
  const replies = [
    Response.json({ challenge_id: challengeId, expires_in_seconds: 300, resend_after_seconds: 30 }, { status: 202 }),
    Response.json({ id: 'cust-uuid', email: null, masked_phone: '+91 ••••• ••345' }, { status: 200 }),
  ]
  const client = createOtpClient(async (url, init) => {
    calls.push([String(url), init!])
    return replies.shift()!
  })

  const requested = await client.requestCode({
    channel: 'mobile',
    identity: '+919000012345',
    challengeId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
  })
  assert.equal(requested.ok, true)
  if (requested.ok) {
    assert.equal(requested.challenge.challengeId, challengeId)
    assert.equal(requested.challenge.expiresInSeconds, 300)
    assert.equal(requested.challenge.resendAfterSeconds, 30)
    assert.equal(requested.challenge.maskedDestination, '+91 ••••• ••345')
  }

  const verified = await client.verifyCode({
    channel: 'mobile',
    identity: '+919000012345',
    challengeId,
    code: '004291',
  })
  assert.deepEqual(verified, {
    ok: true,
    customer: { id: 'cust-uuid', email: null, maskedPhone: '+91 ••••• ••345' },
  })

  assert.equal(calls[0][0], '/api/v1/auth/otp/request')
  assert.deepEqual(JSON.parse(String(calls[0][1].body)), {
    channel: 'mobile',
    identity: '+919000012345',
    challenge_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
  })
  assert.equal(calls[1][0], '/api/v1/auth/otp/verify')
  assert.deepEqual(JSON.parse(String(calls[1][1].body)), {
    channel: 'mobile',
    identity: '+919000012345',
    challenge_id: challengeId,
    code: '004291',
  })
  for (const [, init] of calls) {
    const headers = new Headers(init.headers)
    assert.equal(init.method, 'POST')
    assert.equal(init.credentials, 'include')
    assert.equal(init.cache, 'no-store')
    assert.equal(init.redirect, 'error')
    assert.equal(headers.get('X-MallVerse-CSRF'), '1')
    assert.equal(headers.get('Content-Type'), 'application/json')
  }
})

test('OTP client maps 401, 422, 429, 503 and cancelled requests safely', async () => {
  const challengeId = '11111111-2222-4333-8444-555555555555'
  const statusClient = (status: number, headers?: Record<string, string>) =>
    createOtpClient(async () => new Response(JSON.stringify({ detail: 'secret-provider-info' }), { status, headers }))

  const invalid = await statusClient(401).verifyCode({ channel: 'email', identity: 'a@example.invalid', challengeId, code: '123456' })
  assert.equal(invalid.ok, false)
  if (!invalid.ok) {
    assert.equal(invalid.status, 401)
    assert.doesNotMatch(invalid.message, /secret-provider-info/)
    assert.match(invalid.message, /password/)
  }

  const badInput = await statusClient(422).requestCode({ channel: 'email', identity: 'bad' })
  assert.equal(badInput.ok, false)
  if (!badInput.ok) assert.equal(badInput.status, 422)

  const limited = await statusClient(429, { 'Retry-After': '45' }).requestCode({ channel: 'email', identity: 'a@example.invalid' })
  assert.equal(limited.ok, false)
  if (!limited.ok) {
    assert.equal(limited.status, 429)
    assert.equal(limited.retryAfterSeconds, 45)
    assert.match(limited.message, /0:45/)
  }

  const unavailable = await statusClient(503).requestCode({ channel: 'mobile', identity: '+919000012345' })
  assert.equal(unavailable.ok, false)
  if (!unavailable.ok) {
    assert.equal(unavailable.status, 503)
    assert.doesNotMatch(unavailable.message, /secret-provider-info/)
    assert.match(unavailable.message, /not available/)
  }

  const controller = new AbortController()
  controller.abort()
  const abortedClient = createOtpClient(async (_url, init) => {
    assert.equal(init?.signal?.aborted, true)
    throw new DOMException('Aborted', 'AbortError')
  })
  const aborted = await abortedClient.requestCode({ channel: 'email', identity: 'a@example.invalid', signal: controller.signal })
  assert.equal(aborted.ok, false)
})

test('session restore supports nullable email with validated masked_phone and rejects malformed identities', async () => {
  const phoneOnly = { id: 'phone-cust-id', email: null, masked_phone: '+91 ••••• ••345' }
  const session = createSession(async () => Response.json(phoneOnly))
  await session.restore()
  assert.deepEqual(session.snapshot().customer, {
    id: 'phone-cust-id',
    email: null,
    maskedPhone: '+91 ••••• ••345',
  })

  const linked = createSession(async () => Response.json({
    id: 'linked-id',
    email: 'linked@example.invalid',
    masked_phone: '+91 ••••• ••345',
  }))
  await linked.restore()
  assert.deepEqual(linked.snapshot().customer, {
    id: 'linked-id',
    email: 'linked@example.invalid',
    maskedPhone: '+91 ••••• ••345',
  })

  for (const invalid of [
    { id: 'bad-1', email: null, masked_phone: null },
    { id: 'bad-2', email: null, masked_phone: '+919000012345' },
    { id: 'bad-3', email: 'not-an-email', masked_phone: null },
    { id: '', email: 'a@example.invalid' },
  ]) {
    const s = createSession(async () => Response.json(invalid))
    await s.restore()
    assert.equal(s.snapshot().customer, null)
    assert.equal(s.snapshot().state, 'unavailable')
  }
})

test('authentication UI preserves email default, separate channels, preview isolation and reduced motion', () => {
  const accountSrc = readSrc('src/account/Account.tsx')
  const panelSrc = readSrc('src/account/AuthPanelContent.tsx')
  const otpInputSrc = readSrc('src/account/OtpCodeInput.tsx')
  const mainSrc = readSrc('src/main.tsx')
  const previewSrc = readSrc('src/account/AuthPreviewApp.tsx')
  const previewDataSrc = readSrc('src/account/authPreviewData.ts')
  const cssSrc = readSrc('src/account/account.css')

  // Email remains the default and the live Account uses the shared API client without preview code.
  assert.match(accountSrc, /useState<AuthChannel>\('email'\)/)
  assert.match(accountSrc, /createOtpClient\(fetch\)/)
  assert.doesNotMatch(accountSrc, /authPreview|\/api\/v1\/auth\/otp|OTP_UNAVAILABLE_MESSAGE/)
  assert.doesNotMatch(accountSrc, /customer\.email\[0\]\.toUpperCase\(\)(?!\s*\})/) // guarded by customer?.email

  // Separate Email and Mobile Number tab controls with ARIA tabs semantics.
  assert.match(panelSrc, /role="tablist"/)
  assert.match(panelSrc, /id="auth-tab-email"/)
  assert.match(panelSrc, /id="auth-tab-mobile"/)
  assert.match(panelSrc, /Mobile Number/)
  assert.match(panelSrc, /Continue with password/)
  assert.match(panelSrc, /Verify & Continue/)
  assert.match(panelSrc, /Send OTP/)

  // Accessible single-input OTP component with one-time-code autocomplete and numeric inputMode.
  assert.match(otpInputSrc, /inputMode="numeric"/)
  assert.match(otpInputSrc, /autoComplete="one-time-code"/)
  assert.match(otpInputSrc, /pattern="\[0-9\]\*"/)

  // Explicit dev-only preview gate in main.tsx and zero real session/storage calls in preview.
  assert.match(mainSrc, /import\.meta\.env\.DEV && import\.meta\.env\.MODE === 'auth-preview'/)
  assert.doesNotMatch(previewSrc, /createSession|fetch\(|localStorage|sessionStorage|document\.cookie/)
  assert.match(previewDataSrc, /@mallverse\.invalid/)

  // Reduced motion respected explicitly.
  assert.match(cssSrc, /@media \(prefers-reduced-motion: no-preference\)/)
  assert.match(cssSrc, /@media \(prefers-reduced-motion: reduce\)/)
})
