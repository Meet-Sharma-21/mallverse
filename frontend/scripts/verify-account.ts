import assert from 'node:assert/strict'
import test from 'node:test'
import { registrationPassword } from '../src/account/password.ts'
import { createSession } from '../src/account/session.ts'

const identity = { id: 'customer-id', email: 'customer@example.com' }
const credentials = { email: identity.email, password: 'test-only passphrase' }
const guest = () => new Response(null, { status: 401 })
const done = () => new Response(null, { status: 204 })
const signedIn = () => Response.json({ ...identity, extra: 'discard this' })

test('registration, sign-in confirmation and logout use only the versioned cookie API', async () => {
  const calls: [string, RequestInit][] = []
  const replies = [guest(), done(), done(), signedIn(), signedIn(), done()]
  const session = createSession(async (url, init) => {
    calls.push([String(url), init!])
    return replies.shift()!
  })
  await session.restore()
  await session.submit('register', credentials)
  const receipt = session.snapshot()
  await session.submit('register', credentials)
  assert.deepEqual(session.snapshot(), receipt)
  assert.equal(receipt.notice, 'registered')
  assert.equal(receipt.customer, null)
  await session.submit('login', credentials)
  assert.deepEqual(session.snapshot().customer, identity)
  assert.ok(!JSON.stringify(session.snapshot()).includes(credentials.password))
  await session.submit('logout')
  assert.equal(session.snapshot().customer, null)
  assert.deepEqual(calls.map(([path]) => path),
    ['me', 'register', 'register', 'login', 'me', 'logout'].map(route => '/api/v1/auth/' + route))
  for (const [path, init] of calls) {
    const headers = new Headers(init.headers)
    const read = path.endsWith('/me')
    assert.equal(init.method, read ? 'GET' : 'POST')
    assert.equal(init.credentials, 'include')
    assert.equal(init.cache, 'no-store')
    assert.equal(init.redirect, 'error')
    assert.equal(headers.get('X-MallVerse-CSRF'), read ? null : '1')
    assert.equal(headers.has('Authorization') || headers.has('Cookie'), false)
    if (read || path.endsWith('/logout')) assert.equal(init.body, undefined)
    else {
      assert.equal(headers.get('Content-Type'), 'application/json')
      assert.deepEqual(JSON.parse(String(init.body)), credentials)
    }
  }
})

test('a login response alone cannot establish a customer when cookies are blocked or identity differs', async () => {
  for (const response of [guest(), Response.json({ ...identity, id: 'other' }), Response.json({})]) {
    const session = createSession(async path => String(path).endsWith('login') ? signedIn() : response)
    await session.submit('login', credentials)
    assert.equal(session.snapshot().customer, null)
    assert.ok(session.snapshot().error)
  }
})

test('expired sessions clear identity, while a failed logout never claims success', async () => {
  const replies = [signedIn(), new Response(null, { status: 503 }), guest()]
  const session = createSession(async () => replies.shift()!)
  await session.restore()
  await session.submit('logout')
  assert.deepEqual(session.snapshot().customer, identity)
  assert.match(session.snapshot().error!, /wasn’t confirmed/)
  await session.restore()
  assert.equal(session.snapshot().customer, null)
  assert.equal(session.snapshot().notice, 'expired')
})

test('credential errors are neutral and raw backend details never reach the view', async () => {
  const session = createSession(async () => Response.json({ title: 'private', email: identity.email }, { status: 401 }))
  await session.restore()
  await session.submit('login', credentials)
  assert.equal(session.snapshot().error, 'Incorrect email or password. Please try again.')
  const denied = createSession(async () => new Response(null, { status: 403 }))
  await denied.submit('register', credentials)
  assert.match(denied.snapshot().error!, /verified/)
  const limited = createSession(async () => new Response(null, { status: 429, headers: { 'Retry-After': '60' } }))
  await limited.submit('login', credentials)
  assert.match(limited.snapshot().error!, /60 seconds/)
  const weak = createSession(async () => Response.json({ code: 'weak_password' }, { status: 422 }))
  await weak.submit('register', credentials)
  assert.match(weak.snapshot().error!, /passphrase/)
})

test('network failures conceal stale identity and allow a fresh restore', async () => {
  let online = true
  const session = createSession(async () => {
    if (!online) throw new Error('private network detail')
    return signedIn()
  })
  await session.restore()
  online = false
  await session.restore()
  assert.equal(session.snapshot().state, 'unavailable')
  assert.equal(session.snapshot().customer, null)
  assert.doesNotMatch(session.snapshot().error!, /private/)
  online = true
  await session.restore()
  assert.deepEqual(session.snapshot().customer, identity)
})

test('coalesced reads and duplicate clicks cannot undo logout or cross-tab invalidation', async () => {
  for (const otherTab of [true, false]) {
    let calls = 0
    let release!: (response: Response) => void
    const session = createSession(async () => {
      calls++
      if (calls === 1) return signedIn()
      if (calls === 2) return new Promise<Response>(resolve => { release = resolve })
      return otherTab ? guest() : done()
    })
    await session.restore()
    const stale = session.restore()
    assert.equal(session.restore(), stale)
    if (otherTab) await session.revalidate()
    else await Promise.all([session.submit('logout'), session.submit('logout')])
    release(signedIn())
    await stale
    assert.equal(calls, 3)
    assert.equal(session.snapshot().customer, null)
  }
})

test('registration checks Unicode composition and both length boundaries', () => {
  const check = (password: string) => registrationPassword(password, 'sample@example.com')
  for (const valid of ['Breeze7!', 'Étoile٣_', 'Aa2' + '🌙'.repeat(125)]) {
    assert.equal(check(valid).error, '')
    assert.ok(Object.values(check(valid).checks).every(Boolean))
  }
  for (const invalid of [
    'Breez7!', 'breeze7!', 'BREEZE7!', 'Breezes!', 'Breeze 7', 'Breeze7', 'Breeze7\u0301',
    'E\u0301toil3!', 'Aa2' + '🌙'.repeat(126), 'Password1!', 'Aa1!Aa1!', 'Sample99!', 'MallVerse123!',
  ]) assert.ok(check(invalid).error)
  assert.match(check('Breeze7!').suggestion, /16 or more/)
  assert.match(check('Breeze 7').suggestion, /symbol/)
  assert.match(check('Sample99!').suggestion, /email/)
})
