import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { AuthPreviewApp } from './AuthPreviewApp'

export function mountAuthPreview(container: HTMLElement) {
  createRoot(container).render(
    <StrictMode>
      <AuthPreviewApp />
    </StrictMode>,
  )
}
