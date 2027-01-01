import assert from 'node:assert/strict'
import test from 'node:test'
import { createOtpClient, type OtpRequestResult, type OtpService, type OtpVerifyResult } from '../src/account/otp.ts'
import { createOtpFlow } from '../src/account/otpFlow.ts'
import { createSession } from '../src/account/session.ts'

const email = 'local-otp-fixture@example.com'
const mobile = '+919000012345'
const firstId = '12345678-1234-4234-8234-123456789abc'
const nextId = '12345678-1234-4234-8234-123456789abd'
const customerId = '12345678-1234-4234-8234-123456789ccc'
const csrf = 'X-MallVerse-CSRF'

const sent = (id = firstId) => Response.json(
  { challenge_id: id, expires_in_seconds: 300, resend_after_seconds: 30 }, { status: 202 },
)
const status = (value: number, retry?: string) => new Response(null, {
  status: value,
  headers: retry ? { 'Retry-After': retry } : undefined,
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

for (const [channel, raw, id, profile] of [
  ['email', ' Local-OTP-Fixture@EXAMPLE.COM ', email, { id: customerId, email, masked_phone: null }],
  ['mobile', '90000 12345', mobile, { id: customerId, email: null, masked_phone: '+91 ••••• ••345' }],
] as const) {
  test(channel + ' request, leading-zero verification and authoritative session restoration', async () => {
    const calls: [string, RequestInit][] = []
    const fetcher: typeof fetch = async (path, init) => {
      calls.push([String(path), init!])
      if (String(path).endsWith('request')) return sent()
      // /me remains authoritative for all customer fields after UUID confirmation.
      if (String(path).endsWith('verify')) return Response.json({ ...profile, email: 'ignored@verify.example' })
      return Response.json(profile)
    }
    const client = createOtpClient(fetcher)
    const session = createSession(fetcher)
    const flow = createOtpFlow({
      requestCode: client.requestCode,
      verifyCode: payload => session.verifyOtp(() => client.verifyCode(payload), payload.signal),
    })
    await flow.request(channel, raw)
    assert.equal(flow.snapshot().challenge?.identity, id)
    flow.setCode('001234')
    await flow.verify()
    const expected = channel === 'mobile' ? { id: customerId, email: null, maskedPhone: profile.masked_phone } : { id: customerId, email }
    assert.deepEqual(session.snapshot().customer, expected)
    assert.equal(session.snapshot().state, 'authenticated')
    assert.equal(flow.snapshot().challenge, null)
    assert.equal(flow.snapshot().code, '')
    assert.deepEqual(calls.map(([path]) => path), [
      '/api/v1/auth/otp/request', '/api/v1/auth/otp/verify', '/api/v1/auth/me',
    ])
    assert.deepEqual(JSON.parse(String(calls[0][1].body)), { channel, identity: id })
    assert.deepEqual(JSON.parse(String(calls[1][1].body)), {
      channel, identity: id, challenge_id: firstId, code: '001234',
    })
    for (const [, init] of calls) {
      assert.equal(init.credentials, 'include')
      assert.equal(init.cache, 'no-store')
      assert.equal(new Headers(init.headers).get(csrf), init.method === 'POST' ? '1' : null)
    }
  })
}

test('edits, channel changes and dialog dismissal cancel work and ignore late replies', async () => {
  const client = createOtpClient(async () => sent())
  const first = deferred<OtpRequestResult>()
  const second = deferred<OtpRequestResult>()
  const requests: Parameters<OtpService['requestCode']>[0][] = []
  const flow = createOtpFlow({
    ...client,
    requestCode(payload) {
      requests.push(payload)
      return requests.length === 1 ? first.promise : second.promise
    },
  })
  const stale = flow.request('email', email)
  await flow.request('email', email)
  assert.equal(requests.length, 1)
  flow.reset()
  assert.equal(requests[0].signal?.aborted, true)
  const current = flow.request('mobile', mobile)
  first.resolve(await client.requestCode({ channel: 'email', identity: email }))
  await stale
  assert.equal(flow.snapshot().challenge, null)
  assert.equal(flow.snapshot().pending, 'send')
  second.resolve(await client.requestCode({ channel: 'mobile', identity: mobile }))
  await current
  assert.equal(flow.snapshot().challenge?.channel, 'mobile')
  flow.setCode('001234')
  flow.reset()
  assert.equal(flow.snapshot().code, '')
  assert.equal(flow.snapshot().challenge, null)
})

test('server cooldown, Retry-After, expiry and resend keep the correct challenge ID', async () => {
  let clock = 0
  const fetched: object[] = []
  const replies = [sent(), status(429, '40'), status(503), sent(nextId), status(401)]
  const client = createOtpClient(async (_path, init) => {
    fetched.push(JSON.parse(String(init!.body)))
    return replies.shift()!
  })
  const flow = createOtpFlow(client, () => clock)
  await flow.request('email', email)
  assert.equal(flow.timing().resend, 30)
  await flow.resend()
  assert.equal(fetched.length, 1)
  clock += 30_000
  await flow.resend()
  assert.equal(flow.timing().resend, 40)
  assert.equal(flow.snapshot().challenge?.challengeId, firstId)
  await flow.resend()
  assert.equal(fetched.length, 2)
  clock += 40_000
  await flow.resend()
  assert.match(flow.snapshot().error!, /not available/)
  assert.equal(flow.snapshot().challenge?.challengeId, firstId)
  clock += 240_000
  assert.equal(flow.timing().expired, true)
  flow.setCode('001234')
  await flow.verify()
  assert.equal(fetched.length, 3)
  await flow.resend()
  assert.equal(flow.snapshot().challenge?.challengeId, nextId)
  assert.equal(flow.snapshot().code, '')
  assert.equal(flow.timing().expired, false)
  clock += 30_000
  await flow.resend()
  assert.equal(flow.snapshot().challenge, null)
  assert.match(flow.snapshot().error!, /Request a new code/)
  assert.deepEqual(fetched.map(body => (body as { challenge_id?: string }).challenge_id), [
    undefined, firstId, firstId, firstId, nextId,
  ])
})

test('backend limits survive reset and invalid or unavailable verification leaves a recoverable flow', async () => {
  let clock = 0
  let calls = 0
  const replies = [
    status(429, '20'), sent(), status(401), status(422), status(503), null, status(429, '60'), sent(),
  ]
  const flow = createOtpFlow(createOtpClient(async () => {
    calls++
    const response = replies.shift()
    if (!response) throw new Error('private trace')
    return response
  }), () => clock)
  await flow.request('email', email)
  flow.reset()
  await flow.request('mobile', mobile)
  assert.equal(calls, 1)
  assert.equal(flow.timing().sendRetry, 20)
  clock += 20_000
  await flow.request('mobile', mobile)
  for (const [message, preservable] of [
    [/isn’t valid or has expired/, false], [/6 digits/, false],
    [/not available/, true], [/connection/, true], [/Too many/, true],
  ] as const) {
    flow.setCode('001234')
    await flow.verify()
    assert.match(flow.snapshot().error!, message)
    assert.doesNotMatch(flow.snapshot().error!, /private trace/)
    assert.equal(flow.snapshot().code === '001234', preservable)
    assert.equal(flow.snapshot().challenge?.challengeId, firstId)
  }
  flow.reset()
  await flow.request('email', email)
  flow.setCode('001234')
  await flow.verify()
  assert.equal(flow.timing().verifyRetry, 60)
  assert.equal(calls, 8)
})

test('session confirmation is fenced from duplicate mutations and late aborted responses', async () => {
  const read = deferred<Response>()
  let me = 0
  const session = createSession(async () => ++me === 1 ? read.promise : status(401))
  const cancellation = new AbortController()
  const verify = session.verifyOtp(async () => ({
    ok: true, customer: { id: customerId, email: null, maskedPhone: '+91 ••••• ••345' },
  }), cancellation.signal)
  assert.equal(session.snapshot().pending, 'otp')
  assert.equal(await session.submit('logout'), false)
  await Promise.resolve()
  cancellation.abort()
  read.resolve(Response.json({ id: customerId, email: null, masked_phone: '+91 ••••• ••345' }))
  await verify
  await session.restore()
  assert.equal(me, 2)
  assert.equal(session.snapshot().state, 'guest')
  assert.equal(session.snapshot().customer, null)
})

test('duplicate verify and resend clicks cannot overlap, and closing clears an in-flight code', async () => {
  const api = createOtpClient(async () => sent())
  const waiting = deferred<OtpVerifyResult>()
  let submitted = 0
  let signal: AbortSignal | undefined
  let clock = 0
  const flow = createOtpFlow({
    requestCode: api.requestCode,
    verifyCode(payload) {
      submitted++
      signal = payload.signal
      return waiting.promise
    },
  }, () => clock)
  await flow.request('mobile', mobile)
  clock = 30000
  flow.setCode('001234')
  const active = flow.verify()
  await flow.verify()
  await flow.resend()
  assert.equal(submitted, 1)
  assert.equal(flow.snapshot().pending, 'verify')
  flow.reset()
  assert.equal(signal?.aborted, true)
  waiting.resolve({ ok: true, customer: { id: customerId, email: null, maskedPhone: '+91 ••••• ••345' } })
  assert.equal(await active, undefined)
  assert.equal(flow.snapshot().challenge, null)
  assert.equal(flow.snapshot().code, '')
})

test('a successful OTP response alone cannot sign in with a blocked cookie', async () => {
  const session = createSession(async () => status(401))
  await session.verifyOtp(async () => ({
    ok: true, customer: { id: customerId, email, maskedPhone: null },
  }))
  assert.equal(session.snapshot().customer, null)
  assert.match(session.snapshot().error!, /Allow cookies/)
})
