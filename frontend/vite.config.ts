import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import { premiumAssets, premiumPreviewMode, premiumPreviewRoute } from './src/products/premiumPreview.ts'

const frontendRoot = dirname(fileURLToPath(import.meta.url))
const previewDirectory = '.premium-preview'
const defaultApiProxyTarget = 'http://127.0.0.1:8000'

function resolveApiProxyTarget(rawTarget: string | undefined): string {
  const trimmed = rawTarget?.trim()
  if (!trimmed) return defaultApiProxyTarget
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('VITE_API_PROXY_TARGET must be a valid HTTP(S) origin URL.')
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) {
    throw new Error('VITE_API_PROXY_TARGET must be an HTTP(S) origin without credentials.')
  }
  if (parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new Error('VITE_API_PROXY_TARGET must specify an origin only without path, query, or hash.')
  }
  return parsed.origin
}

function servePremiumModels(): Plugin {
  const allowedFiles = new Set(Object.values(premiumAssets).map(asset => asset?.filename))
  return {
    name: 'mallverse-local-premium-preview',
    configureServer(server) {
      const route = server.config.base + premiumPreviewRoute
      server.middlewares.use(async (request, response, next) => {
        const path = request.url?.split('?', 1)[0]
        if (!path?.startsWith(route)) return next()

        const filename = path.slice(route.length)
        const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress ?? '')
        if (!local || !allowedFiles.has(filename) || request.method !== 'GET') {
          response.writeHead(404).end()
          return
        }
        try {
          const bytes = await readFile(resolve(server.config.root, previewDirectory, filename))
          response.writeHead(200, { 'Content-Type': 'model/gltf-binary', 'Cache-Control': 'no-store' }).end(bytes)
        } catch {
          response.writeHead(404).end()
        }
      })
    },
  }
}

export default defineConfig(({ command, mode, isPreview }) => {
  const premiumPreview = command === 'serve' && !isPreview && mode === premiumPreviewMode
  const env = loadEnv(mode, frontendRoot, 'VITE_')
  const apiProxyTarget = resolveApiProxyTarget(env.VITE_API_PROXY_TARGET ?? process.env.VITE_API_PROXY_TARGET)
  return {
    plugins: [react(), ...(premiumPreview ? [servePremiumModels()] : [])],
    server: {
      host: premiumPreview ? '127.0.0.1' : undefined,
      proxy: {
        '/api': {
          target: apiProxyTarget,
          changeOrigin: true,
        },
      },
      // Block direct Vite file requests in both normal and preview development modes.
      fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', `**/${previewDirectory}/**`] },
    },
  }
})
