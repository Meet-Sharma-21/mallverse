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
