import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { Account } from './account/Account'
import type { Overlay } from './customerOverlay'
import { ShoppingButton } from './shopping/ShoppingButton'
import './siteHeader.css'

export type HeaderControls = {
  menuOpen: boolean
  settings: HTMLDivElement | null
}

export function SiteHeader({ shopping, journal, discovering, onShop, onSearch, onOverlay, onMenu, onSettings, children }: {
  shopping: boolean
  journal: boolean
  discovering: boolean
  onShop: () => void
  onSearch: () => void
  onOverlay: (overlay: Overlay) => void
  onMenu: (open: boolean) => void
  onSettings: (slot: HTMLDivElement | null) => void
  children: ReactNode
}) {
  const panel = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const close = () => panel.current?.close()
    window.addEventListener('hashchange', close)
    return () => window.removeEventListener('hashchange', close)
  }, [])

  function dismiss() {
    panel.current?.close()
    onMenu(false)
    if (document.querySelector('.arrival[data-playing="true"]')) {
      // Restore movement keys as soon as the modal releases focus. The
      // disabled camera registers its tabindex again on the next frame.
      if (document.activeElement instanceof HTMLButtonElement) document.activeElement.blur()
      requestAnimationFrame(() => {
        document.querySelector<HTMLElement>('.store-tour, .mall-stage canvas[tabindex]')?.focus({ preventScroll: true })
      })
    }
  }

  return (
    <header className="site-header">
      <nav aria-label="Main" className="site-links">
        <a href={discovering ? '#explore' : '#discover'} aria-current={discovering ? 'page' : undefined}>
          Explore
        </a>
        <a className="site-shop" href="#catalogue" onClick={onShop} aria-current={shopping ? 'page' : undefined}>
          Shop
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5">
            <path d="M4 16 16 4M5 4h11v11" />
          </svg>
        </a>
        <a href="#blog" aria-current={journal ? 'page' : undefined}>Blog</a>
      </nav>
      <a className="site-wordmark" href="#" aria-label="MallVerse home">
        <Monogram />
        <span>MallVerse</span>
      </a>
      <div className="site-tools">
        <button type="button" aria-label="Search products" title="Search products" onClick={onSearch}>
          <svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.55">
            <circle cx="10" cy="10" r="7.25" /><path d="m15.3 15.3 6 6" />
          </svg>
        </button>
        <Account onOverlay={onOverlay} />
        <ShoppingButton onOpen={open => onOverlay(open ? 'bag' : null)} onShop={onShop} />
        <button type="button" className="site-menu-trigger" aria-haspopup="dialog" aria-label="Menu"
          onClick={() => { panel.current?.showModal(); onMenu(true) }}>
          <span>Menu</span>
          <svg aria-hidden="true" width="22" height="16" viewBox="0 0 22 16" stroke="currentColor" strokeWidth="1.5">
            <path d="M0 5h22M5 11h17" />
          </svg>
        </button>
      </div>
      <dialog className="mall-menu" ref={panel} aria-label="Mall menu" onClose={() => onMenu(false)} onCancel={dismiss} onClick={event => {
        if (event.target === panel.current || (event.target as Element).closest('a, .commerce-store-item button')) dismiss()
      }}>
        <div className="mall-menu-content">
          <header>
            <span>MallVerse</span>
            <button type="button" aria-label="Close menu" onClick={dismiss}>×</button>
          </header>
          <div className="site-settings" ref={onSettings} />
          <a className="compact-blog" href="#blog">Blog</a>
          {children}
        </div>
      </dialog>
    </header>
  )
}

export function Monogram() {
  return (
    <svg aria-hidden="true" width="40" height="34" viewBox="0 0 44 36" fill="none" stroke="currentColor" strokeWidth="1.65">
      <path d="M2 32 10 4l12 21L34 4l8 28M9 32l4-14 9 15 9-15 4 14" />
    </svg>
  )
}
