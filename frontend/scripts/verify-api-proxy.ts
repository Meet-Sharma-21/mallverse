import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { test } from 'node:test'
import { apiProxy } from '../apiProxy.ts'

const current = apiProxy()
const rollback = apiProxy('http://127.0.0.1:8000')

function forward(selected: typeof current, cookies: string, requested = selected.scope, path = '/api/v1/auth/me') {
  const req = new IncomingMessage(new Socket())
  req.url = path
  req.headers = { cookie: cookies, 'x-mallverse-target': requested, origin: 'http://localhost:5173', 'x-mallverse-csrf': '1' }
  const res = new ServerResponse(req)
  const bypass = selected.proxy.bypass!(req, res, selected.proxy)
  return { req, bypass, res }
}

function receive(selected: typeof current, cookie: string) {
  const events = new EventEmitter()
  type ProxyServer = Parameters<NonNullable<typeof selected.proxy.configure>>[0]
  selected.proxy.configure!(events as ProxyServer, selected.proxy)
  const headers = { 'set-cookie': [cookie, 'unrelated=discard'] }
  events.emit('proxyRes', { headers })
  return headers['set-cookie']
}

test('Laravel default and explicit FastAPI rollback each have one canonical target', () => {
  assert.equal(current.proxy.target, 'http://127.0.0.1:8001')
  assert.equal(current.scope, apiProxy(' http://127.0.0.1:8001/ ').scope)
  assert.equal(rollback.proxy.target, 'http://127.0.0.1:8000')
  assert.notEqual(rollback.scope, current.scope)
  for (const invalid of ['invalid', 'ftp://localhost', 'http://user@localhost', 'http://localhost/api', 'https://localhost?q']) {
    assert.throws(() => apiProxy(invalid))
  }
})

test('sessions survive round trips only through the issuing target, including cookie deletion', () => {
  for (const name of ['mallverse_session', '__Host-mallverse_session']) {
    for (const value of ['example==; HttpOnly; Path=/; SameSite=Lax; Secure', '; Max-Age=0; Path=/; HttpOnly']) {
      assert.deepEqual(receive(current, name + '=' + value), [name + '_' + current.scope + '=' + value])
    }
    const [a] = receive(current, name + '=first')
    const [b] = receive(rollback, name + '=second')
    const jar = [a, b, name + '=legacy', 'unrelated=other'].join('; ')
    assert.equal(forward(current, jar).req.headers.cookie, name + '=first')
    assert.equal(forward(rollback, jar).req.headers.cookie, name + '=second')
    for (const cookies of [b, a + '; ' + a, name + '=legacy']) {
      assert.equal(forward(current, cookies).req.headers.cookie, undefined)
    }
    assert.equal(forward(current, jar, current.scope, '/api/v1/malls').req.headers.cookie, undefined)
  }
})

test('a stale tab cannot send a login to a switched target, while matching requests retain Origin and CSRF', () => {
  const stale = forward(current, '', rollback.scope, '/api/v1/auth/login')
  assert.equal(stale.bypass, false)
  assert.equal(stale.res.getHeader('X-MallVerse-Reload'), '1')
  const matching = forward(current, '')
  assert.equal(matching.bypass, undefined)
  assert.deepEqual(matching.req.headers, { origin: 'http://localhost:5173', 'x-mallverse-csrf': '1' })
})

test('scoped session cookies forward to account endpoints only and block traversal or unrelated paths', () => {
  const addressId = '51f5fae7-63c1-4fc0-a8c9-151418c3f2e1'
  const accountPaths = [
    '/api/v1/account/profile',
    '/api/v1/account/addresses',
    `/api/v1/account/addresses/${addressId}`,
    `/api/v1/account/addresses/${addressId}/default`,
    '/api/v1/account/profile?check=1',
  ]
  const blockedPaths = [
    '/api/v1/malls',
    '/api/v1/health/ready',
    '/api/v1/account',
    '/api/v1/account/',
    '/api/v1/account-extra/profile',
    '/api/v1/auth-extra/me',
    '/api/v1/account/../malls',
    '/api/v1/account/%2e%2e/malls',
    '/api/v1/account/addresses//default',
    '/api/v1/account\\profile',
  ]

  for (const name of ['mallverse_session', '__Host-mallverse_session']) {
    const [laravelCookie] = receive(current, name + '=laravel-sess')
    const [fastapiCookie] = receive(rollback, name + '=fastapi-sess')
    const jar = [laravelCookie, fastapiCookie, name + '=legacy', 'unrelated=drop'].join('; ')

    for (const path of accountPaths) {
      assert.equal(forward(current, jar, current.scope, path).req.headers.cookie, name + '=laravel-sess', path)
      assert.equal(forward(rollback, jar, rollback.scope, path).req.headers.cookie, name + '=fastapi-sess', path)
      assert.equal(forward(current, fastapiCookie, current.scope, path).req.headers.cookie, undefined, path)
      assert.equal(forward(current, laravelCookie + '; ' + laravelCookie, current.scope, path).req.headers.cookie, undefined, path)
      const stale = forward(current, jar, rollback.scope, path)
      assert.equal(stale.bypass, false, path)
      assert.equal(stale.res.getHeader('X-MallVerse-Reload'), '1', path)
      assert.equal(stale.res.getHeader('Cache-Control'), 'no-store', path)
    }

    for (const path of blockedPaths) {
      assert.equal(forward(current, jar, current.scope, path).req.headers.cookie, undefined, path)
    }
  }
})
