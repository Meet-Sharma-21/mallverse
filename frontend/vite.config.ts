import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { premiumAssets, premiumPreviewMode, premiumPreviewRoute } from './src/products/premiumPreview.ts'

const previewDirectory = '.premium-preview'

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
  return {
    plugins: [react(), ...(premiumPreview ? [servePremiumModels()] : [])],
    server: {
      host: premiumPreview ? '127.0.0.1' : undefined,
      // Block direct Vite file requests in both normal and preview development modes.
      fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', `**/${previewDirectory}/**`] },
    },
  }
})
