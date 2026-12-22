declare const __MALLVERSE_API_SCOPE__: string

// Vite dev only. A tab left open during a proxy switch must discard its
// in-memory catalogue and identity before contacting the new backend.
const scope = typeof __MALLVERSE_API_SCOPE__ === 'string' ? __MALLVERSE_API_SCOPE__ : ''

export async function requestApi(fetcher: typeof fetch, path: string, options: RequestInit) {
  if (!scope) return fetcher(path, options)
  const headers = new Headers(options.headers)
  headers.set('X-MallVerse-Target', scope)
  const response = await fetcher(path, { ...options, headers })
  if (response.headers.get('X-MallVerse-Reload') === '1') {
    window.location.reload()
    throw new Error('API target changed')
  }
  return response
}
