import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../../index.css'
import { AccountPreviewApp } from './AccountPreviewApp.tsx'

const container = document.getElementById('root')!

if (import.meta.env.DEV && import.meta.env.MODE === 'account-preview') {
  createRoot(container).render(
    <StrictMode>
      <AccountPreviewApp />
    </StrictMode>,
  )
} else {
  container.textContent = 'Account preview is available only in development mode (--mode account-preview).'
}
