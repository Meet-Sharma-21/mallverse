import { createHash } from 'node:crypto'
import type { ProxyOptions } from 'vite'

const laravel = 'http://127.0.0.1:8001'
const fastapi = 'http://127.0.0.1:8000'
const sessionNames = ['mallverse_session', '__Host-mallverse_session']

function resolveTarget(raw: string | undefined) {
  const value = raw?.trim() || laravel
  if (!URL.canParse(value)) throw new Error('VITE_API_PROXY_TARGET must be a valid HTTP(S) origin URL.')
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) {
    throw new Error('VITE_API_PROXY_TARGET must be an HTTP(S) origin without credentials, path, query or hash.')
  }
  return url.origin
}

// Browser cookies share a host across ports. Only the selected upstream sees its
// own cookie, under the name it expects. Ignore legacy, unrelated and ambiguous cookies.
function requestCookie(header: string, scope: string) {
  const cookies = header.split(';').map(part => part.trim())
  const matches = sessionNames.flatMap(name => {
    const prefix = name + '_' + scope + '='
    return cookies.filter(part => part.startsWith(prefix)).map(part => name + '=' + part.slice(prefix.length))
  })
  return matches.length === 1 ? matches[0] : undefined
}

const scopedCookiePath = /^\/api\/v1\/(?:auth|account)\/[A-Za-z0-9/_-]+$/

function shouldForwardCookie(url: string | undefined) {
  if (!url) return false
  const path = url.split(/[?#]/, 1)[0]
  return scopedCookiePath.test(path) && !path.includes('//')
}

export function apiProxy(raw?: string) {
  const target = resolveTarget(raw)
  const scope = createHash('sha256').update(target).digest('hex').slice(0, 24)
  const backend = target === laravel ? 'laravel' : target === fastapi ? 'fastapi' : 'custom'
  const proxy: ProxyOptions = {
    target,
    changeOrigin: true,
    bypass(req, res) {
      const requested = req.headers['x-mallverse-target']
      delete req.headers['x-mallverse-target']
      if (requested !== undefined && requested !== scope) {
        res?.setHeader('X-MallVerse-Reload', '1')
        res?.setHeader('Cache-Control', 'no-store')
        return false
      }
      const cookie = requestCookie(req.headers.cookie ?? '', scope)
      delete req.headers.cookie
      if (cookie && shouldForwardCookie(req.url)) req.headers.cookie = cookie
    },
    configure(server) {
      server.on('proxyRes', response => {
        const headers = response.headers
        headers['x-mallverse-backend'] = backend
        delete headers['x-mallverse-reload']
        // Rename on both login and deletion. Preserve the value and every cookie attribute.
        if (headers['set-cookie']) {
          headers['set-cookie'] = headers['set-cookie'].flatMap(cookie => {
            const name = cookie.split('=', 1)[0]
            return sessionNames.includes(name) ? [name + '_' + scope + cookie.slice(name.length)] : []
          })
        }
      })
    },
  }
  return { scope, proxy }
}
