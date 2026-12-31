import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

const root = document.getElementById('root')!

if (import.meta.env.DEV && import.meta.env.MODE === 'auth-preview') {
  void import('./account/authPreviewEntry.tsx').then(module => module.mountAuthPreview(root))
} else {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}
